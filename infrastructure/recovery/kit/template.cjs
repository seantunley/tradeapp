const fs = require("node:fs")
const build = (source)=> {
 const ref = Ref=>({Ref}), att=(id,k="Arn")=>({"Fn::GetAtt":[id,k]}), sub=s=>({"Fn::Sub":s})
 const iam=(Action,Resource,Condition)=>({Effect:"Allow",Action,Resource,...(Condition?{Condition}:{})})
 const policy=(PolicyName,Statement)=>({PolicyName,PolicyDocument:{Version:"2012-10-17",Statement}})
 const resource=(type,Properties,retain=false)=>({Type:"AWS::"+type,Properties,...(retain?{DeletionPolicy:"Retain",UpdateReplacePolicy:"Retain"}:{})})
 const sealed=sub("${Kits.Arn}/sealed/*")
 const resources={
   Kits:resource("S3::Bucket",{
     PublicAccessBlockConfiguration:{BlockPublicAcls:true,IgnorePublicAcls:true,BlockPublicPolicy:true,RestrictPublicBuckets:true},
     OwnershipControls:{Rules:[{ObjectOwnership:"BucketOwnerEnforced"}]},
     VersioningConfiguration:{Status:"Enabled"},
     BucketEncryption:{ServerSideEncryptionConfiguration:[{ServerSideEncryptionByDefault:{SSEAlgorithm:"AES256"}}]},
     LifecycleConfiguration:{Rules:[
       {Id:"Window",Prefix:"sealed/",Status:"Enabled",ExpirationInDays:30,NoncurrentVersionExpiration:{NoncurrentDays:2}},
       {Id:"Markers",Prefix:"sealed/",Status:"Enabled",ExpiredObjectDeleteMarker:true}
     ]}
   },true),
   TLS:resource("S3::BucketPolicy",{Bucket:ref("Kits"),PolicyDocument:{Version:"2012-10-17",Statement:[
     {Effect:"Deny",Principal:"*",Action:"s3:*",Resource:[att("Kits"),sub("${Kits.Arn}/*")],Condition:{Bool:{"aws:SecureTransport":"false"}}}
   ]}},true),
   WrappingKey:resource("KMS::Key",{Description:"TradeApp development kit decryption",KeySpec:"RSA_3072",KeyUsage:"ENCRYPT_DECRYPT",
     KeyPolicy:{Version:"2012-10-17",Statement:[{Effect:"Allow",Principal:{AWS:sub("arn:aws:iam::${AWS::AccountId}:root")},Action:"kms:*",Resource:"*"}]}},true),
   Deposit:resource("IAM::User",{Policies:[policy("NewObjectsOnly",[iam("s3:PutObject",sealed,{StringEquals:{"s3:if-none-match":"*","s3:x-amz-server-side-encryption":"AES256"}})])]}),
   Logs:resource("Logs::LogGroup",{RetentionInDays:14}),
   VerifierRole:resource("IAM::Role",{
     AssumeRolePolicyDocument:{Version:"2012-10-17",Statement:[{Effect:"Allow",Principal:{Service:"lambda.amazonaws.com"},Action:"sts:AssumeRole"}]},
     Policies:[policy("TestDevelopmentKit",[
       iam("s3:ListBucket",att("Kits"),{StringEquals:{"s3:prefix":"sealed/"}}),iam("s3:GetObject",sealed),
       iam("kms:Decrypt",att("WrappingKey"),{StringEquals:{"kms:EncryptionAlgorithm":"RSAES_OAEP_SHA_256"}}),
       iam("s3:PutObject",sub("arn:aws:s3:::${ReportBucket}/state/kit.json")),
       iam(["logs:CreateLogStream","logs:PutLogEvents"],att("Logs"))
     ])]
   }),
   TestKit:resource("Lambda::Function",{
     Runtime:"nodejs22.x",Timeout:60,MemorySize:256,Handler:"index.handler",Role:att("VerifierRole"),
     LoggingConfig:{LogGroup:ref("Logs")},Environment:{Variables:{KIT_BUCKET:ref("Kits"),RECOVERY_BUCKET:ref("ReportBucket"),KIT_KEY:att("WrappingKey")}},
     Code:{ZipFile:source}
   }),
   Daily:resource("Events::Rule",{State:ref("ScheduleState"),ScheduleExpression:"cron(45 23 * * ? *)",
      Targets:[{Id:"VerifyLatest",Arn:att("TestKit"),Input:JSON.stringify({action:"latest"}),RetryPolicy:{MaximumEventAgeInSeconds:300,MaximumRetryAttempts:1}}]}),
   Invoke:resource("Lambda::Permission",{FunctionName:ref("TestKit"),Principal:"events.amazonaws.com",Action:"lambda:InvokeFunction",SourceArn:att("Daily")})
 }
 return {AWSTemplateFormatVersion:"2010-09-09",Description:"Development configuration kit in Cape Town",
   Parameters:{ReportBucket:{Type:"String",AllowedPattern:"tradeapp-dev-recovery-vault-[a-z0-9]+"},ScheduleState:{Type:"String",Default:"DISABLED",AllowedValues:["DISABLED","ENABLED"]}},
   Rules:{CapeTown:{Assertions:[{Assert:{"Fn::Equals":[ref("AWS::Region"),"af-south-1"]},AssertDescription:"Cape Town only"}]}},
   Resources:resources,Outputs:{Bucket:{Value:ref("Kits")},Writer:{Value:ref("Deposit")},Key:{Value:att("WrappingKey")},Verifier:{Value:ref("TestKit")}}}
}
process.stdout.write(JSON.stringify(build(fs.readFileSync(__dirname + "/verify.cjs", "utf8"))))
