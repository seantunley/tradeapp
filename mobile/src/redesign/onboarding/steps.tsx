import React, { useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { Field, Btn, Labelled, TextLink } from "../ui";
import { C } from "../tokens";
import { TYPE, body } from "../fonts";
import { Select } from "../submit/controls";
import { Form, Key, LABELS, Problems, PROVINCES, ROLES, ENTITY_LABELS, VAT_LABELS, CONTACT_LABELS, STEP_KEYS, STEPS, displayValue, formatCipc } from "./model";
import { onboardingDocuments } from "./draft";

type Props = { form: Form; set: <K extends Key>(k: K, value: Form[K]) => void; step: number;
  problems: Problems; touched: Set<Key>; mark: (key: Key) => void; reveal: boolean; disabled: boolean;
  wide: boolean; edit: (step: number) => void; openPrivacy: () => void };
type TextKey = { [K in Key]: Form[K] extends string ? K : never }[Key];
type BoolKey = { [K in Key]: Form[K] extends boolean ? K : never }[Key];

export function OnboardingStep({ form: f, set, step, problems, touched, mark, reveal, disabled, wide, edit, openPrivacy }: Props) {
  const [optionalOpen, setOptionalOpen] = useState(false);
  const [inlineKey, setInlineKey] = useState<TextKey | null>(null);
  const inputs = useRef<Partial<Record<TextKey, TextInput | null>>>({});
  const error = (key: Key) => reveal || touched.has(key) ? problems[key] : undefined;
  const field = (k: TextKey, maxLength: number, extra: React.ComponentProps<typeof Field> = {}) =>
    <Labelled label={LABELS[k]} error={error(k)}><Field ref={(input) => { inputs.current[k] = input; }} value={f[k]} maxLength={maxLength} editable={!disabled}
      onChangeText={(v) => set(k, k === "company_reg_no" ? formatCipc(v) : v)} onBlur={() => mark(k)} testID={"ob-" + k} {...extra} /></Labelled>;
  const pair = (a: React.ReactNode, b: React.ReactNode) => wide
    ? <View style={{ flexDirection: "row", gap: 14 }}><View style={{ flex: 1, minWidth: 0 }}>{a}</View><View style={{ flex: 1, minWidth: 0 }}>{b}</View></View>
    : <>{a}{b}</>;
  const select = (k: TextKey, options: string[]) => <Labelled label={LABELS[k]} error={error(k)}>
    <Select title={LABELS[k]} value={f[k]} options={options} placeholder="Select…" disabled={disabled}
      onChange={(v) => { set(k, v); mark(k); }} testID={"ob-" + k} /></Labelled>;
  const choices = (k: TextKey, options: Record<string, string>) => <Labelled label={LABELS[k]} error={error(k)}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {Object.entries(options).map(([v, label]) => <Pressable key={v} accessibilityRole="radio" accessibilityState={{ checked: f[k] === v, disabled }} disabled={disabled}
        onPress={() => { set(k, v); mark(k); }} style={{ borderWidth: 1, borderColor: f[k] === v ? C.white : C.mist, borderRadius: 10,
          minHeight: 48, justifyContent: "center", paddingVertical: 12, paddingHorizontal: 14, backgroundColor: f[k] === v ? C.slate : C.ink }}>
        <Text style={[TYPE.textSm, { color: C.white }]}>{label}</Text></Pressable>)}
    </View></Labelled>;
  const check = (k: BoolKey, label: string) => <View style={{ gap: 4 }}>
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: f[k], disabled }} disabled={disabled}
      onPress={() => { set(k, !f[k]); mark(k); }} style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 }}>
      <View style={{ width: 24, height: 24, borderWidth: 1, borderColor: f[k] ? C.white : C.fog,
        backgroundColor: f[k] ? C.white : C.ink, borderRadius: 5, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ color: C.void, fontWeight: "700" }}>{f[k] ? "✓" : ""}</Text>
      </View><Text style={[TYPE.textSm, { color: C.white, flex: 1 }]}>{label}</Text>
    </Pressable>{error(k) ? <Text accessibilityRole="alert" style={[TYPE.textSm, { color: C.red }]}>{error(k)}</Text> : null}</View>;
  const note = (label: string) => <Text style={[TYPE.textSm, { color: C.sand }]}>{label}</Text>;
  if (step === 0) return <>
    {pair(field("first_name", 60, { autoComplete: "given-name", returnKeyType: "next", onSubmitEditing: () => inputs.current.surname?.focus() }), field("surname", 60, { autoComplete: "family-name", returnKeyType: "next", onSubmitEditing: () => inputs.current.email?.focus() }))}
    {field("email", 254, { keyboardType: "email-address", autoCapitalize: "none", autoComplete: "email", returnKeyType: "next", onSubmitEditing: () => inputs.current.mobile?.focus() })}
    {field("mobile", 20, { keyboardType: "phone-pad", autoComplete: "tel", placeholder: "082 000 0000" })}
    {select("role", ROLES)}
    {field("referral_code", 20, { autoCapitalize: "characters", placeholder: "Optional" })}
  </>;
  if (step === 1) return <>
    {field("registered_name", 120, { autoComplete: "organization" })}
    {field("dealership", 120, { placeholder: "Name customers know you by" })}
    {choices("entity_type", ENTITY_LABELS)}
    {f.entity_type !== "sole_proprietor" && field("company_reg_no", 40, { placeholder: "YYYY/NNNNNN/NN" })}
    {choices("vat_registered", VAT_LABELS)}
    {f.vat_registered === "yes" && field("vat_no", 20, { keyboardType: "number-pad" })}
    {note("Additional business registration and tax details are encrypted in your application. Only authorised TradeApp staff can review them.")}
    {field("tax_no", 30, { keyboardType: "number-pad", placeholder: "Optional — may be supplied during verification" })}
  </>;
  if (step === 2) return <>
    {field("address", 400, { placeholder: "Street, suburb, town, postcode" })}
    {check("same_registered_address", "Registered address is the same as the trading address")}
    {!f.same_registered_address && field("registered_address", 400, { placeholder: "Street, suburb, town, postcode" })}
    {select("province", PROVINCES)}
    <Labelled label="Regions covered" error={error("regions")}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {PROVINCES.map((p) => <Pressable key={p} disabled={disabled} accessibilityRole="checkbox" accessibilityState={{ checked: f.regions.includes(p), disabled }}
          onPress={() => { set("regions", f.regions.includes(p) ? f.regions.filter((x) => x !== p) : [...f.regions, p]); mark("regions"); }}
          style={{ borderWidth: 1, borderColor: f.regions.includes(p) ? C.white : C.mist, backgroundColor: f.regions.includes(p) ? C.slate : C.ink, borderRadius: 10, padding: 12, minHeight: 48, justifyContent: "center" }}>
          <Text style={[TYPE.textSm, { color: C.white }]}>{p}</Text>
        </Pressable>)}
      </View>
    </Labelled>
    <Labelled label="Additional dealership sites" error={error("additional_sites")} hint="Optional — list every additional branch.">
      <View style={{ gap: 8 }}>
        {f.additional_sites.map((site, i) => <View key={i} style={{ gap: 6 }}>
          <Field value={site} maxLength={400} editable={!disabled} accessibilityLabel={"Branch " + (i + 1) + " address"}
            onChangeText={(value) => set("additional_sites", f.additional_sites.map((s, n) => n === i ? value : s))}
            onBlur={() => mark("additional_sites")} placeholder={"Branch " + (i + 1) + " address"} />
          <Btn small label="Remove branch" disabled={disabled} onPress={() => set("additional_sites", f.additional_sites.filter((_, n) => n !== i))} />
        </View>)}
        <Btn label="Add another branch" small disabled={disabled || f.additional_sites.length >= 20} onPress={() => set("additional_sites", [...f.additional_sites, ""])} />
      </View>
    </Labelled>
    <Btn small label={optionalOpen || !!problems.accounts_contact_email ? "Hide optional details" : "Add website and accounts contact (optional)"} onPress={() => setOptionalOpen((v) => !v)} disabled={disabled || !!problems.accounts_contact_email} />
    {(optionalOpen || !!problems.accounts_contact_email) && <View style={{ gap: 12 }}>{field("website", 200, { autoCapitalize: "none", placeholder: "Optional" })}
    {field("accounts_contact_name", 120)}
    {pair(field("accounts_contact_phone", 30, { keyboardType: "phone-pad" }), field("accounts_contact_email", 254, { keyboardType: "email-address", autoCapitalize: "none" }))}</View>}
  </>;
  if (step === 3) return <>
    {onboardingDocuments.required.map((doc, i) => <View key={doc} style={{ borderBottomWidth: 1, borderColor: C.mist, paddingVertical: 12, gap: 6 }}>
      <Text style={[TYPE.textMd, { color: C.white }]}>{doc}</Text>
      {note(["Confirms the registered business and its legal identity.", "Confirms the location from which your dealership trades.", "TradeApp will explain any additional requirements during verification."][i])}
      {note("Prepare for verification · no upload required now")}
    </View>)}
    {note("You can continue without uploading documents. Do not email identity documents, banking information or tax certificates unless TradeApp provides a verified secure channel.")}
  </>;
  if (step === 4) return <>
    {choices("notifications", CONTACT_LABELS)}
    {check("privacy_acknowledged", "I have read the privacy policy and understand how my application information is processed.")}
    <TextLink label="Read TradeApp's privacy policy" size={14} onPress={openPrivacy} />
    {check("application_declaration", "I confirm that I am authorised to apply on behalf of this business and that the information is accurate. I understand that access is subject to verification and approval.")}
    {check("marketing_opt_in", "I would like to receive optional TradeApp news and marketing updates.")}
    {note("Marketing is optional and does not affect your application. Platform trading terms will be provided before activation.")}
  </>;
  const editableText: TextKey[] = ["first_name", "surname", "email", "mobile", "registered_name", "dealership", "address", "website", "accounts_contact_name", "accounts_contact_phone", "accounts_contact_email"];
  return <>{STEP_KEYS.slice(0, 5).map((keys, i) => keys.length ? <View key={i} style={{ gap: 12, borderWidth: 1, borderRadius: 12, borderColor: C.mist, padding: 16 }}>
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
      <Text style={[body(700), { color: C.white, fontSize: 16 }]}>{STEPS[i]}</Text>
      <Btn small label="Edit" disabled={disabled} onPress={() => edit(i)} />
    </View>
    {keys.filter((k) => !(k === "vat_no" && f.vat_registered !== "yes") && !(k === "company_reg_no" && f.entity_type === "sole_proprietor")).map((k) =>
      <View key={k} style={{ gap: 4 }}>{inlineKey === k && editableText.includes(k as TextKey) ? <>{field(k as TextKey, ({ first_name: 60, surname: 60, email: 254, mobile: 20, address: 400, website: 200, accounts_contact_email: 254, accounts_contact_phone: 30 } as Partial<Record<TextKey, number>>)[k as TextKey] ?? 120)}<Btn small label="Done" disabled={disabled} onPress={() => { mark(k); setInlineKey(null); }} /></> : <><View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}><Text style={[TYPE.textSm, { color: C.sand, flex: 1 }]}>{LABELS[k]}</Text>{editableText.includes(k as TextKey) && <Btn small kind="link" label="Edit" accessibilityLabel={"Edit " + LABELS[k]} disabled={disabled} onPress={() => setInlineKey(k as TextKey)} />}</View><Text style={[TYPE.textMd, { color: C.white }]}>{displayValue(f, k)}</Text>{problems[k] ? <Text style={[TYPE.textSm, { color: C.red }]}>{problems[k]}</Text> : null}</>}</View>)}
  </View> : null)}<View style={{ gap: 6 }}><Text style={[body(700), { color: C.white, fontSize: 16 }]}>What happens next</Text>{note("1. Application review")}{note("2. Business and document verification")}{note("3. Account activation after approval")}</View></>;
}
