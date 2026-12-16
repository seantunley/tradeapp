"""Generate the billing trial stack from the reviewed verifier beside this file."""
import json
from pathlib import Path


def stack():
    def ref(name):
        return {"Ref": name}

    def arn(name):
        return {"Fn::GetAtt": [name, "Arn"]}

    def sub(template):
        return {"Fn::Sub": template}

    def item(kind, props, keep=False):
        return {"Type": "AWS::" + kind, "Properties": props,
                **({"DeletionPolicy": "Retain", "UpdateReplacePolicy": "Retain"} if keep else {})}

    def policy(name, *statements):
        return {"PolicyName": name, "PolicyDocument": {"Version": "2012-10-17", "Statement": list(statements)}}

    def allow(action, resource, conditions=None):
        return {"Effect": "Allow", "Action": action, "Resource": resource,
                **({"Condition": conditions} if conditions else {})}

    def role(service, *statements):
        return item("IAM::Role", {"AssumeRolePolicyDocument": {"Version": "2012-10-17", "Statement": [
            {"Effect": "Allow", "Principal": {"Service": service + ".amazonaws.com"}, "Action": "sts:AssumeRole"}]},
            "Policies": [policy("DevelopmentBilling", *statements)]})

    def env(name, value):
        return {"Name": name, "Value": value}

    def execute(source):
        # Buildspec shell runs only the fixed verifier, with no repository, artifacts or user-supplied commands.
        return "umask 077 && printf %s '" + source.replace("'", "'\\''") + "' > verify.py && /tmp/verifier/bin/python -I verify.py"

    lock = Path(__file__).with_name("requirements.txt").read_text(encoding="utf-8")
    build = json.dumps({"version": "0.2", "phases": {"install": {"runtime-versions": {"python": "3.12"}, "commands": [
        "python3 -m venv /tmp/verifier",
        "printf %s '" + lock.replace("'", "'\\''") + "' > /tmp/verifier/requirements.txt",
        "/tmp/verifier/bin/pip install --quiet --only-binary=:all: --require-hashes -r /tmp/verifier/requirements.txt"]},
        "build": {"commands": [
        execute(Path(__file__).with_name("verify.py").read_text(encoding="utf-8"))]}}})
    objects = [sub("${Vault.Arn}/sealed/" + name + "/*") for name in ("billing", "redis")]
    reports = [sub("arn:aws:s3:::${ReportBucket}/state/" + name + "-offsite.json") for name in ("billing", "redis")]
    return {
        "AWSTemplateFormatVersion": "2010-09-09",
        "Description": "Development billing recovery in Cape Town",
        "Parameters": {
            "ReportBucket": {"Type": "String", "AllowedPattern": "tradeapp-dev-recovery-vault-[a-z0-9]+"},
            "PostgresDigest": {"Type": "String", "AllowedPattern": "sha256:[0-9a-f]{64}",
                               "Description": "Reviewed linux/amd64 digest for getlago/postgres-partman:15.0-alpine"},
            "RedisDigest": {"Type": "String", "AllowedPattern": "sha256:[0-9a-f]{64}",
                            "Description": "Reviewed linux/amd64 digest for redis:8.2"},
            "ScheduleState": {"Type": "String", "Default": "DISABLED", "AllowedValues": ["ENABLED", "DISABLED"]}},
        "Rules": {"Region": {"Assertions": [{"Assert": {"Fn::Equals": [ref("AWS::Region"), "af-south-1"]},
                                              "AssertDescription": "Cape Town only"}]}},
        "Resources": {
            "Vault": item("S3::Bucket", {
                "PublicAccessBlockConfiguration": {"BlockPublicAcls": True, "IgnorePublicAcls": True,
                                                   "BlockPublicPolicy": True, "RestrictPublicBuckets": True},
                "VersioningConfiguration": {"Status": "Enabled"},
                "OwnershipControls": {"Rules": [{"ObjectOwnership": "BucketOwnerEnforced"}]},
                "BucketEncryption": {"ServerSideEncryptionConfiguration": [
                    {"ServerSideEncryptionByDefault": {"SSEAlgorithm": "AES256"}}]},
                "LifecycleConfiguration": {"Rules": [
                    {"Id": "Window", "Prefix": "sealed/", "Status": "Enabled", "ExpirationInDays": 30,
                     "NoncurrentVersionExpiration": {"NoncurrentDays": 1}}]}}, True),
            "TLS": item("S3::BucketPolicy", {"Bucket": ref("Vault"), "PolicyDocument": {
                "Version": "2012-10-17", "Statement": [{"Effect": "Deny", "Principal": "*", "Action": "s3:*",
                "Resource": [arn("Vault"), sub("${Vault.Arn}/*")],
                "Condition": {"Bool": {"aws:SecureTransport": "false"}}}]}}, True),
            "Key": item("KMS::Key", {"Description": "Development billing archive key", "KeySpec": "RSA_3072",
                "KeyUsage": "ENCRYPT_DECRYPT", "KeyPolicy": {"Version": "2012-10-17", "Statement": [
                    {"Effect": "Allow","Principal": {"AWS": sub("arn:aws:iam::${AWS::AccountId}:root")},
                     "Action": "kms:*", "Resource": "*"}]}}, True),
            "Deposit": item("IAM::User", {"Policies": [policy("NewObjectsOnly", allow("s3:PutObject", objects, {
                "StringEquals": {"s3:if-none-match": "*", "s3:x-amz-server-side-encryption": "AES256"}}))]}),
            "Logs": item("Logs::LogGroup", {"RetentionInDays": 14}),
            "VerifyRole": role("codebuild", allow(["logs:CreateLogStream", "logs:PutLogEvents"], arn("Logs")),
                allow("s3:ListBucket", arn("Vault"), {"StringEquals": {"s3:prefix": ["sealed/billing/", "sealed/redis/"]}}),
                allow("s3:GetObject", objects), allow("s3:PutObject", reports),
                allow("kms:Decrypt", arn("Key"), {"StringEquals": {"kms:EncryptionAlgorithm": "RSAES_OAEP_SHA_256"}})),
            "Restore": item("CodeBuild::Project", {
                "Source": {"Type": "NO_SOURCE", "BuildSpec": build}, "Artifacts": {"Type": "NO_ARTIFACTS"},
                "TimeoutInMinutes": 15, "QueuedTimeoutInMinutes": 10, "ConcurrentBuildLimit": 1,
                "ServiceRole": arn("VerifyRole"), "LogsConfig": {"CloudWatchLogs": {
                    "Status": "ENABLED", "GroupName": ref("Logs")}},
                "Environment": {"Image": "aws/codebuild/standard:7.0", "Type": "LINUX_CONTAINER",
                    "ComputeType": "BUILD_GENERAL1_SMALL", "PrivilegedMode": True,
                    "EnvironmentVariables": [env("BILLING_BUCKET", ref("Vault")), env("BILLING_KEY", arn("Key")),
                                             env("REPORT_BUCKET", ref("ReportBucket")),
                                             env("POSTGRES_DIGEST", ref("PostgresDigest")),
                                             env("REDIS_DIGEST", ref("RedisDigest"))]}}),
            "TriggerRole": role("events", allow("codebuild:StartBuild", arn("Restore"))),
            "Daily": item("Events::Rule", {
                "State": ref("ScheduleState"), "ScheduleExpression": "cron(50 0 * * ? *)",
                "Targets": [{"Id": "Restore", "Arn": arn("Restore"), "RoleArn": arn("TriggerRole"),
                             "RetryPolicy": {"MaximumEventAgeInSeconds": 600, "MaximumRetryAttempts": 1}}]})},
        "Outputs": {"Vault": {"Value": ref("Vault")}, "Writer": {"Value": ref("Deposit")},
                    "Key": {"Value": arn("Key")}, "Verifier": {"Value": ref("Restore")}}}


if __name__ == "__main__":
    print(json.dumps(stack(), separators=(",", ":")))
