/**
 * The design system's shared parts on one page (#476), for the side-by-side check against the prototype's own
 * markup (docs/design/reskin-476/gallery.html: the same content, the same layout) and as a reference for the screen
 * builders. Development builds only; sample data.
 */
import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Redirect } from "expo-router";

import { toast } from "@/src/components/feedback/toast";
import { body, heading, TYPE } from "@/src/redesign/fonts";
import { Gauge } from "@/src/redesign/Gauge";
import { Columns, Main, Page, PageHead, Rail } from "@/src/redesign/Page";
import { Sheet } from "@/src/redesign/Sheet";
import { DTable, type Col } from "@/src/redesign/Table";
import { C, REDESIGN, useDesk } from "@/src/redesign/tokens";
import { Btn, Callout, Chip, Chips, Field, Labelled, Panel, PasswordField, Plate, Row, Rows, Seg, Tag, TabsBar, TextLink, Toggle } from "@/src/redesign/ui";

type Car = { name: string; meta: string; what: string; value: string; left: string; hot?: boolean; act: string };

const CARS: Car[] = [
  { name: "2018 Mercedes-Benz C180", meta: "NU 44 KP GP · Sandton", what: "TransUnion trade", value: "R 268 000", left: "18h", hot: true, act: "Give cover" },
  { name: "2021 Ford Ranger 2.2 XLT", meta: "CA 901-334 · Stellenbosch", what: "TransUnion trade", value: "R 371 000", left: "1d 4h", act: "Give cover" },
  { name: "2017 Mercedes-Benz C200 AMG Line", meta: "ND 123-456 · TA-24822", what: "1 cover", value: "R 271 000", left: "4d 0h", act: "Choose a cover" },
  { name: "2019 Toyota Hilux 2.8 GD-6 Raider", meta: "CA 482-913 · TA-24817", what: "3 covers", value: "R 322 000–R 338 000", left: "6d 0h", act: "Choose a cover" },
  { name: "2019 VW Polo GTI", meta: "CA 77-562 · Cape Town", what: "TransUnion trade", value: "R 289 000", left: "6d 2h", act: "Give cover" },
  { name: "2022 BMW X3 xDrive20d M Sport", meta: "JK 42 LP GP · TA-24830", what: "4 covers", value: "R 700 000–R 726 000", left: "9d 0h", act: "Choose a cover" },
  { name: "2020 Suzuki Swift 1.2 GL", meta: "SAMPLE 01 GP · Pretoria", what: "TransUnion trade", value: "R 139 000", left: "10d 2h", act: "Give cover" },
  { name: "2016 Toyota Corolla 1.6 Prestige", meta: "CY 330-112 · Bellville", what: "2 covers", value: "R 158 000–R 161 000", left: "12d 5h", act: "Choose a cover" },
];

const sand = [TYPE.textSm, { color: C.sand }];

const COLS: Col<Car>[] = [
  { key: "car", label: "Car", flex: 1.6, render: (c) => (
    <View>
      <Text style={[heading(600), { fontSize: 16, lineHeight: 18, marginBottom: 2, color: C.white }]}>{c.name}</Text>
      <Text style={sand}>{c.meta}</Text>
    </View>
  ) },
  { key: "value", label: "Covers or trade value", flex: 1.2, align: "right", render: (c) => (
    <View style={{ alignItems: "flex-end" }}>
      <Text style={sand}>{c.what}</Text>
      <Text style={[heading(600), { fontSize: 18, lineHeight: 27, color: C.white }]}>{c.value}</Text>
    </View>
  ) },
  { key: "left", label: "Live feed", width: 140, align: "right", render: (c) => (
    <View style={{ alignItems: "flex-end" }}>
      <Text style={[TYPE.textSm, { color: c.hot ? C.amber : C.white }]}>{c.left}</Text>
      <Text style={sand}>left in the feed</Text>
    </View>
  ) },
  { key: "act", label: "", width: 160, align: "right", render: (c) => <Btn small kind={c.hot ? "primary" : "ghost"} label={c.act} onPress={() => toast.info(`${c.act}: ${c.name}`)} testID={`act-${c.name}`} /> },
];

export default function DesignGallery() {
  const desk = useDesk();
  const [chip, setChip] = useState("all");
  const [seg, setSeg] = useState<string | null>("fair");
  const [email, setEmail] = useState(true);
  const [sms, setSms] = useState(false);
  const [tab, setTab] = useState("market");
  const [open, setOpen] = useState(false);
  const [sure, setSure] = useState(false);
  if (!__DEV__ || !REDESIGN) return <Redirect href="/" />;

  const controls = (
    <Panel title="Buttons and choices" right={<TextLink label="History" size={16} onPress={() => {}} style={{ paddingVertical: 0 }} />}>
      <View style={s.row}>
        <Btn kind="primary" label="Give cover" />
        <Btn label="Choose a cover" />
        <Btn kind="danger" label="Decline this car" />
        <Btn kind="primary" small label="Sell to" />
        <Btn small icon="phone" label="Call" />
        <Btn kind="primary" label="Sending" disabled />
        <Btn small label="Open a dialog" onPress={() => setOpen(true)} testID="gallery-open" />
        <Btn small label="Show a toast" onPress={() => toast.success("Cover placed")} testID="gallery-toast" />
      </View>
      <Chips>
        {[["all", "All · 7"], ["call", "Ready to sell · 3"], ["give", "Give cover · 4"], ["today", "Leaving the feed within 24h · 1"]].map(([k, l]) => (
          <Chip key={k} label={l} on={chip === k} onPress={() => setChip(k)} />
        ))}
      </Chips>
      <Seg options={[{ key: "poor", label: "Poor" }, { key: "fair", label: "Fair" }, { key: "good", label: "Good" }]} value={seg} onChange={setSeg} />
      <View style={s.row}>
        <Toggle value={email} onChange={setEmail} label="Email" />
        <Toggle value={sms} onChange={setSms} label="SMS" />
        <View style={{ flex: 1, minWidth: 200 }}>
          <TabsBar label="Car details" tabs={[{ key: "market", label: "Market" }, { key: "covers", label: "Covers" }, { key: "photos", label: "Photos" }]} value={tab} onChange={setTab} />
        </View>
      </View>
    </Panel>
  );

  const rail = (
    <>
      <Panel title="Tags, plates and callouts">
        <View style={s.tags}>
          <Tag label="New covers" /><Tag label="Closing" tone="amber" /><Tag label="Deal done" tone="green" />
          <Tag label="Declined" tone="red" /><Tag label="Valuing" tone="dim" /><Tag label="Off the feed" tone="line" />
        </View>
        <View style={s.tags}><Plate text="ND 123-456" /><Plate small text="CA 482-913" /></View>
        <Callout lead="Leaves the live feed in 18h">Give your cover before it goes.</Callout>
        <Callout tone="ok" lead="Cover placed">The submitting dealer sees your number; other dealers never do.</Callout>
        <Callout tone="dim" lead="What happens next">The car is in the live feed for 14 days, and covers stay open until you record the outcome.</Callout>
      </Panel>
      <Panel title="Fields">
        <Labelled label="Email"><Field defaultValue="dealer@example.com" /></Labelled>
        <Labelled label="Your cover"><Field prefix="R" defaultValue="268 000" keyboardType="numeric" /></Labelled>
        <Labelled label="Mobile" error="Enter a 10-digit mobile number."><Field bad defaultValue="082 000" /></Labelled>
        <Labelled label="Password"><PasswordField defaultValue="sample-only" /></Labelled>
      </Panel>
      <Panel title="Where the covers sit">
        <View style={{ paddingBottom: 12 }}>
          <Gauge min={250000} max={360000} lo={255000} hi={281000} val={268000} dots={[262000, 271000, 275000]} amount={268000}
            title="TransUnion trade value" caption="Each dot is a cover" />
        </View>
      </Panel>
      <Panel title="This month">
        <Rows><Row label="Cars submitted" value="3" /><Row label="Deals done" value="0" /><Row label="Covers given" value="3" /></Rows>
      </Panel>
    </>
  );

  const sheet = (
    <Sheet open={open} onClose={() => setOpen(false)} title="Decline this car?" testID="gallery-dialog"
      actions={<>
        <Btn kind="danger" block={!desk} label="Decline" onPress={() => setOpen(false)} style={desk && s.dlgBtn} />
        <Btn block={!desk} label="Cancel" onPress={() => setOpen(false)} style={desk && s.dlgBtn} />
      </>}>
      <Text style={[TYPE.textMd, { color: C.sand }]}>It moves to Declined. You can still give a cover while it&apos;s in the live feed.</Text>
      <Btn kind="link" label="More options" onPress={() => setSure(true)} testID="gallery-more" />
      <Sheet open={sure} onClose={() => setSure(false)} title="Are you sure?" testID="gallery-inner"
        actions={<Btn block={!desk} label="Cancel" onPress={() => setSure(false)} style={desk && s.dlgBtn} />}>
        A dialog opened from a dialog.
      </Sheet>
    </Sheet>
  );

  const head = <PageHead title="Design system" sub="Sample data · the shared parts every dealer screen builds on"
    right={desk ? <Btn kind="primary" icon="getCover" small={false} label="Get cover" /> : undefined} />;

  if (!desk) {
    return (
      <Page>
        {head}
        {controls}
        <Panel title="To do, soonest first">
          <Rows>
            {CARS.slice(0, 4).map((c) => (
              <Row key={c.name}>
                <View style={{ flexShrink: 1 }}>
                  <Text style={[heading(600), { fontSize: 24, lineHeight: 26, color: C.white }]}>{c.name}</Text>
                  <Text style={sand}>{c.meta}</Text>
                </View>
                <Text style={[body(700), { fontSize: 16, color: C.white, flexShrink: 0 }]}>{c.value.split("–")[0]}</Text>
              </Row>
            ))}
          </Rows>
        </Panel>
        {rail}
        {sheet}
      </Page>
    );
  }

  return (
    <Page fit>
      {head}
      <Columns>
        <Main>
          {controls}
          <DTable label="Cars to do" columns={COLS} rows={CARS} rowKey={(c) => c.name} onOpen={(c) => toast.info(`Opened ${c.name}`)} testID="gallery-table" />
        </Main>
        <Rail>{rail}</Rail>
      </Columns>
      {sheet}
    </Page>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  tags: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  dlgBtn: { minWidth: 140 },
});
