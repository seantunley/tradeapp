/**
 * The help centre (#823), opened from the Help button as a dialog and at /support as a page. Wide: a topic rail on the
 * left (Start here, the four topics, Contact support) and the chosen page on the right. Phone: four topic shortcuts.
 * Pages: Start here (guides and common questions), a topic (its guides and questions), a guide (numbered steps and
 * related questions) and Contact support (passed in, so it keeps the feedback form and the vehicle it is about).
 * One search covers guides and questions and replaces the page while it has text.
 */
import React, { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View, type TextInput, type ViewStyle } from "react-native";

import { TextLink } from "../auth/parts";
import { body, TYPE } from "../fonts";
import { NavIcon, type IconName } from "../NavIcon";
import { Reveal } from "../Reveal";
import { Sheet } from "../Sheet";
import { PolicyArticle } from "./PolicyArticle";
import { phone as p, PhoneCard } from "../Phone";
import { C, HOME, radius } from "../tokens";
import { Btn, Field } from "../ui";
import { FAQ, FAQ_TOPICS, GUIDES, matchesFaq, matchesGuide, type FaqTopic } from "./content";
import { AccessHelp, DealerTickets } from "./Tickets";

type Page = { kind: "home" } | { kind: "topic"; topic: FaqTopic } | { kind: "guide"; index: number } | { kind: "contact" }
  | { kind: "tickets"; id?: string; start?: "general" | "bug" | "feature" };

const TOPIC_ICON: Record<FaqTopic, IconName> = {
  "Getting started": "getCover", Covers: "giveCover", "Reports & values": "vinReports", Account: "user",
};
const COMMON = ["How long do covers stay open?", "Do I have to sell to the highest cover?", "Which Trust Report do I give the customer?",
  "Where do I find Reports?", "How do I change my password?"];
/** The rail stays in view while the page scrolls (web only: React Native has no sticky position). */
const sticky = { position: "sticky", top: 0 } as unknown as ViewStyle;
const faqs = FAQ.map((item, index) => ({ item, index }));
const guides = GUIDES.map((guide, index) => ({ guide, index }));
const navId = (topic: FaqTopic) => `help-nav-${topic.toLowerCase().replace(/[^a-z]+/g, "-")}`;
const countOf =(topic: FaqTopic) => GUIDES.filter(g => g.topic === topic).length + FAQ.filter(f => f[0] === topic).length;

function Question({ question, answer, open, onPress, index }: {
  question: string; answer: string; open: boolean; onPress: () => void; index: number;
}) {
  return (
    <View style={[s.question, open && s.questionOpen]}>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open}
        testID={`faq-${index}`} style={({ hovered, pressed }) => [s.questionHead, (hovered || pressed) && s.hover]}>
        <Text style={s.questionText}>{question}</Text>
        <NavIcon name={open ? "chevUp" : "down"} size={17} color={C.sand} />
      </Pressable>
      <Reveal open={open}><Text style={s.answer}>{answer}</Text></Reveal>
    </View>
  );
}

function Questions({ items }: { items: { item: (typeof FAQ)[number]; index: number }[] }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <View style={s.list}>
      {items.map(({ item: [, question, answer], index }) => (
        <Question key={question} question={question} answer={answer} index={index} open={open === index}
          onPress={() => setOpen(previous => previous === index ? null : index)} />
      ))}
    </View>
  );
}

function GuideTile({ index, onOpen, wide }: { index: number; onOpen: () => void; wide: boolean }) {
  const guide = GUIDES[index];
  return (
    <Pressable onPress={onOpen} accessibilityRole="button" accessibilityLabel={`${guide.title}. ${guide.summary}`} testID={`guide-${index}`}
      style={({ hovered, pressed }) => [s.tile, wide && s.tileWide, (hovered || pressed) && s.tileHover]}>
      <View style={s.tileIcon} aria-hidden><NavIcon name={guide.icon} size={18} color={C.green} /></View>
      <View style={s.tileCopy}>
        <Text style={s.tileTitle}>{guide.title}</Text>
        <Text style={s.small}>{guide.summary}</Text>
        <Text style={[s.caption, s.tileMeta]}>{`${guide.topic} · ${guide.steps.length} steps`}</Text>
      </View>
      <NavIcon name="chevron" size={15} color={C.sand} />
    </Pressable>
  );
}

function GuideTiles({ items, onOpen, wide }: { items: { index: number }[]; onOpen: (index: number) => void; wide: boolean }) {
  if (!wide) return (
    <PhoneCard>
      {items.map(({ index }, i) => {
        const guide = GUIDES[index];
        return (
          <Pressable key={index} accessibilityRole="button" accessibilityLabel={`${guide.title}. ${guide.summary}`}
            testID={`guide-${index}`} onPress={() => onOpen(index)}
            style={({ pressed }) => [p.row, s.phoneGuide, i < items.length - 1 && [p.edge, s.divided], pressed && s.pressed]}>
            <View style={s.guideIcon}><NavIcon name={guide.icon} color={HOME.tiles.get.light} size={20} /></View>
            <View style={[p.grow, { gap: 3 }]}>
              <Text style={p.label}>{guide.title}</Text>
              <Text style={p.meta}>{`${guide.topic} · ${guide.steps.length} steps`}</Text>
            </View>
            <NavIcon name="chevron" color={HOME.hint} size={16} />
          </Pressable>
        );
      })}
    </PhoneCard>
  );
  return (
    <View style={[s.list, wide && s.tiles]}>
      {items.map(({ index }) => <GuideTile key={index} index={index} wide={wide} onOpen={() => onOpen(index)} />)}
    </View>
  );
}

function PhoneLibrary({ topic, onOpen }: { topic: FaqTopic | null; onOpen: (index: number) => void }) {
  const [questions, setQuestions] = useState(false);
  const items = topic ? guides.filter(({ guide }) => guide.topic === topic) : guides;
  const answers = topic ? faqs.filter(({ item }) => item[0] === topic) : faqs;
  const showAnswers = questions || !items.length;
  return (
    <View style={s.stack}>
      {items.length ? (
        <View style={s.switcher} accessibilityRole="tablist" accessibilityLabel="Help content">
          {["Guides", "Questions"].map((name, i) => {
            const selected = showAnswers === (i === 1);
            return (
              <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected }}
                testID={`help-show-${i ? "questions" : "guides"}`} onPress={() => setQuestions(i === 1)}
                style={[p.grow, s.choice, selected && s.selected]}>
                <Text style={[p.label, { color: selected ? C.white : HOME.hint }]}>{name}</Text>
                <Text style={[TYPE.textXs, { color: selected ? HOME.tiles.get.light : HOME.hint }]}>{i ? answers.length : items.length}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : <Text accessibilityRole="header" style={p.sub}>Questions</Text>}
      {showAnswers ? <Questions items={answers} /> : <GuideTiles items={items} wide={false} onOpen={onOpen} />}
    </View>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={s.section}>
      <Text accessibilityRole="header" style={s.sectionTitle}>{title}</Text>
      {children}
    </View>
  );
}

function GuidePage({ index, onBack, onContact }: { index: number; onBack: () => void; onContact: () => void }) {
  const guide = GUIDES[index];
  const related = faqs.filter(({ item }) => item[0] === guide.topic).slice(0, 4);
  return (
    <View style={s.page} testID="help-guide-page">
      <Pressable onPress={onBack} accessibilityRole="link" testID="help-guide-back" style={({ hovered }) => [s.crumb, hovered && s.crumbHover]}>
        <NavIcon name="back" size={15} color={C.sand} />
        <Text style={s.small}>{guide.topic}</Text>
      </Pressable>
      <View style={s.lead}>
        <Text accessibilityRole="header" style={s.title}>{guide.title}</Text>
        <Text style={s.leadText}>{guide.summary}</Text>
      </View>
      <View role="list" style={s.steps}>
        {guide.steps.map((step, i) => (
          <View key={step} role="listitem" style={s.step}>
            <View style={s.rail}>
              <View style={s.dot}><Text style={s.dotText}>{i + 1}</Text></View>
              {i < guide.steps.length - 1 ? <View style={s.line} /> : null}
            </View>
            <Text style={s.stepText}>{step}</Text>
          </View>
        ))}
      </View>
      {related.length ? <Section title="Related questions"><Questions items={related} /></Section> : null}
      <View style={s.stuck}>
        <View style={{ flex: 1, minWidth: 200, gap: 2 }}>
          <Text style={s.tileTitle}>Still stuck?</Text>
          <Text style={s.small}>Our support team can walk you through it.</Text>
        </View>
        <Btn small kind="graphite" icon="chat" iconColor={C.whatsapp} label="Contact support" onPress={onContact} testID="help-guide-contact" />
      </View>
    </View>
  );
}

function RailItem({ label, icon, count, selected, onPress, testID }: {
  label: string; icon: IconName; count?: number; selected: boolean; onPress: () => void; testID: string;
}) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" aria-current={selected ? "page" : undefined} testID={testID}
      style={({ hovered }) => [s.railItem, selected ? s.railSelected : hovered && s.hover]}>
      <NavIcon name={icon} size={16} color={selected ? C.white : C.sand} />
      <Text style={[s.railLabel, selected && s.railLabelOn]}>{label}</Text>
      {count != null ? <Text style={s.caption}>{count}</Text> : null}
    </Pressable>
  );
}

export function HelpCentre({ wide, contact, hours, about, toTop, tickets, initialTicket }: {
  wide: boolean; contact: ReactNode; hours: string; about?: string;
  tickets?: "dealer" | "public"; initialTicket?: string;
  /** Native: scrolls the enclosing scroll region back to its top when the page changes. */
  toTop?: () => void;
}) {
  const [showPolicy, setShowPolicy] = useState(false);
  const policy = showPolicy ? (
    <Sheet open title="Privacy policy" width={740} icon="key" onClose={() => setShowPolicy(false)} testID="help-privacy">
      <PolicyArticle />
    </Sheet>
  ) : null;
  const [page, setPage] = useState<Page>(initialTicket ? { kind: "tickets", id: initialTicket } : { kind: "home" });
  const [query, setQuery] = useState("");
  const search = useRef<TextInput>(null);
  const top = useRef<View>(null);
  const { height } = useWindowDimensions();
  // A new page starts at its top, in the dialog and on the phone page alike (web: the View is a DOM node).
  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current) { opened.current = true; return; }
    if (Platform.OS !== "web") { toTop?.(); return; }
    // Scroll the dialog (or the page) that holds the help centre back to its top.
    let node = (top.current as unknown as HTMLElement | null)?.parentElement ?? null;
    while (node && !(node.scrollHeight > node.clientHeight && /(auto|scroll)/.test(getComputedStyle(node).overflowY))) node = node.parentElement;
    if (node) node.scrollTop = 0;
  }, [page, toTop]);
  const go = (next: Page) => { setQuery(""); setPage(next); };
  const searching = query.trim().length > 0;
  const topicOf = page.kind === "topic" ? page.topic : page.kind === "guide" ? GUIDES[page.index].topic : null;

  const foundGuides = guides.filter(({ guide }) => matchesGuide(query, guide));
  const foundFaqs = faqs.filter(({ item }) => matchesFaq(query, item));
  const results = foundGuides.length + foundFaqs.length;
  const ticketLabel = tickets === "dealer" ? "My tickets" : "Can’t sign in?";
  const openTickets = () => go({ kind: "tickets" });
  const ticketLinks = tickets ? (
    <View style={s.ticketLinks}>
      {tickets === "dealer" ? <>
        <Btn small kind="primary" icon="plus" label="New ticket" testID="help-new-ticket" onPress={() => go({ kind: "tickets", start: "general" })} />
        <Btn small kind="graphite" icon="history" label="My tickets" testID="help-my-tickets" onPress={openTickets} />
        <Btn small kind="link" label="Report a bug" onPress={() => go({ kind: "tickets", start: "bug" })} />
        <Btn small kind="link" label="Request a feature" onPress={() => go({ kind: "tickets", start: "feature" })} />
      </> : <Btn small kind="primary" icon="key" label="Get help signing in" testID="help-access" onPress={openTickets} />}
    </View>
  ) : null;

  const content = searching ? (
    <View style={s.page} testID="help-results">
      <Text accessibilityLiveRegion="polite" style={s.small}>{`${results} ${results === 1 ? "result" : "results"} for “${query.trim()}”`}</Text>
      {foundGuides.length ? <Section title="Guides"><GuideTiles items={foundGuides} wide={wide} onOpen={index => go({ kind: "guide", index })} /></Section> : null}
      {foundFaqs.length ? <Section title="Questions"><Questions key={query} items={foundFaqs} /></Section> : null}
      {!results ? (
        <View style={s.empty}>
          <Text style={s.tileTitle}>Nothing matches that search.</Text>
          <Text style={s.small}>Try another word, or ask our support team.</Text>
          <View style={{ flexDirection: "row", gap: 16, flexWrap: "wrap" }}>
            <TextLink label="Clear search" onPress={() => setQuery("")} />
            <TextLink label="Contact support" onPress={() => go({ kind: "contact" })} />
          </View>
        </View>
      ) : null}
    </View>
  ) : page.kind === "tickets" ? (
    tickets === "dealer" ? <DealerTickets key={page.id || page.start || "list"} initialTicket={page.id} start={page.start} reference={about} />
      : tickets === "public" ? <AccessHelp /> : null
  ) : page.kind === "guide" ? (
    <GuidePage index={page.index} onBack={() => go({ kind: "topic", topic: GUIDES[page.index].topic })} onContact={() => go({ kind: "contact" })} />
  ) : page.kind === "contact" ? null : page.kind === "topic" ? (
    <View style={s.page} testID="help-topic">
      {wide ? <View style={s.lead}>
        <Text accessibilityRole="header" style={s.title}>{page.topic}</Text>
      </View> : null}
      {wide && guides.some(({ guide }) => guide.topic === page.topic) ? (
        <Section title="Guides">
          <GuideTiles items={guides.filter(({ guide }) => guide.topic === page.topic)} wide={wide} onOpen={index => go({ kind: "guide", index })} />
        </Section>
      ) : null}
      {wide ? <Section title="Questions"><Questions key={page.topic} items={faqs.filter(({ item }) => item[0] === page.topic)} /></Section>
        : <PhoneLibrary key={page.topic} topic={page.topic} onOpen={index => go({ kind: "guide", index })} />}
    </View>
  ) : (
    <View style={s.page} testID="help-home">
      {wide ? <View style={s.lead}>
        <Text accessibilityRole="header" style={s.title}>How can we help?</Text>
        <Text style={s.leadText}>Step-by-step guides for the everyday jobs, and answers to common questions.</Text>
      </View> : null}
      {ticketLinks}
      {about ? (
        <Pressable onPress={() => go({ kind: "contact" })} accessibilityRole="button" testID="help-about-vehicle"
          style={({ hovered }) => [s.about, hovered && s.hover]}>
          <NavIcon name="info" size={16} color={C.sky} />
          <Text style={[s.small, { flex: 1, color: C.paper }]}>{`Need help with ${about}? Contact support and include its reference.`}</Text>
          <NavIcon name="chevron" size={15} color={C.sand} />
        </Pressable>
      ) : null}
      {wide ? <>
        <Section title="Guides"><GuideTiles items={guides} wide onOpen={index => go({ kind: "guide", index })} /></Section>
        <Section title="Common questions"><Questions items={faqs.filter(({ item }) => COMMON.includes(item[1]))} /></Section>
      </> : <PhoneLibrary topic={null} onOpen={index => go({ kind: "guide", index })} />}
    </View>
  );

  // Kept mounted while Help is open, hidden on other pages, so a feedback draft survives searching and switching
  // topics. It resets when the vehicle changes (Feedback's key) or Help closes.
  const onContact = !searching && page.kind === "contact";
  const contactPage = (
    <View style={[s.page, !onContact && s.hidden]} testID={onContact ? "help-contact" : undefined} aria-hidden={!onContact}>
      <View style={s.lead}>
        <Text accessibilityRole="header" style={s.title}>Contact support</Text>
        <Text style={s.leadText}>Talk to our team on WhatsApp, by phone or by email, or send us feedback.</Text>
      </View>
      {onContact ? ticketLinks : null}
      {contact}
    </View>
  );

  const searchBox = (
    <View style={s.search}>
      <View style={s.searchIcon} pointerEvents="none" aria-hidden><NavIcon name="search" size={19} color={C.sand} /></View>
      <Field ref={search} value={query} onChangeText={setQuery} placeholder={wide ? "Search guides and questions" : "Search guides and FAQs"} accessibilityLabel="Search help"
        returnKeyType="search" autoCorrect={false} style={[s.searchInput, !wide && s.phoneSearch]} testID="faq-search" />
      {query ? <Pressable accessibilityRole="button" accessibilityLabel="Clear search" style={s.clearSearch}
        onPress={() => { setQuery(""); search.current?.focus(); }} testID="faq-clear-search">
        <NavIcon name="x" size={17} color={C.paper} />
      </Pressable> : null}
    </View>
  );

  if (!wide) {
    // Both layouts keep the same root and a keyed "main" holding a keyed contact page, so crossing the breakpoint
    // doesn't remount Feedback and lose a draft (#824 review).
    return (
      <View ref={top} style={s.stack} testID="help-centre">
        <View key="nav" style={s.stack}>
          <View style={[p.row, { flexWrap: "wrap" }]}>
            <Text accessibilityRole="header" style={[p.title, { flexGrow: 1 }]}>Help centre</Text>
            {!onContact ? <Btn small label="Contact support" icon="chat" iconColor={HOME.tiles.get.light} kind="graphite"
              onPress={() => go({ kind: "contact" })} testID="help-nav-contact" /> : null}
          </View>
          {page.kind !== "tickets" ? searchBox : null}
          <View style={[p.row, { justifyContent: "space-between" }]}>
            {!searching && page.kind === "home" ? <Text accessibilityRole="header" style={p.sub}>Topics</Text> :
              <Pressable testID="help-nav-home" onPress={() => go({ kind: "home" })} accessibilityRole="button" style={s.quickLink}>
                <NavIcon name="back" color={C.green} size={16} /><Text style={[p.link, { color: C.green }]}>All topics</Text>
              </Pressable>}
            <Pressable testID="help-nav-privacy" onPress={() => setShowPolicy(true)} accessibilityRole="button" style={s.quickLink}>
              <NavIcon name="lock" color={HOME.hint} size={15} /><Text style={p.meta}>Privacy policy</Text>
            </Pressable>
          </View>
          {!searching && page.kind === "home" ? (
            <View role="group" accessibilityLabel="Help topics" style={s.topics}>
              {FAQ_TOPICS.map(topic => (
                <Pressable key={topic} accessibilityRole="button" onPress={() => go({ kind: "topic", topic })}
                  testID={navId(topic)} style={({ pressed }) => [p.row, s.topic, pressed && s.pressed]}>
                  <NavIcon name={TOPIC_ICON[topic]} size={19} color={HOME.tiles.get.light} />
                  <Text style={[p.grow, s.topicName]}>{topic}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          {!searching && page.kind === "topic" ? <Text accessibilityRole="header" style={p.name}>{page.topic}</Text> : null}
        </View>
        <View key="main" style={s.stack}>
          {content}
          <View key="contact">{contactPage}</View>
        </View>
        {policy}
      </View>
    );
  }
  return (
    <View ref={top} style={[s.wide, { minHeight: Math.max(480, Math.min(720, height - 220)) }]} testID="help-centre">
      <View key="nav" role="navigation" accessibilityLabel="Help topics" style={[s.nav, Platform.OS === "web" && sticky]}>
        <RailItem label="Start here" icon="help" selected={!searching && page.kind === "home"} onPress={() => go({ kind: "home" })} testID="help-nav-home" />
        <Text style={[s.caption, s.navHead]}>Topics</Text>
        {FAQ_TOPICS.map(topic => (
          <RailItem key={topic} label={topic} icon={TOPIC_ICON[topic]} count={countOf(topic)} selected={!searching && topicOf === topic}
            onPress={() => go({ kind: "topic", topic })} testID={navId(topic)} />
        ))}
        <View style={s.navRule} />
        {tickets ? <RailItem label={ticketLabel} icon={tickets === "dealer" ? "history" : "key"} selected={!searching && page.kind === "tickets"}
          onPress={openTickets} testID="help-nav-tickets" /> : null}
        <RailItem label="Contact support" icon="chat" selected={!searching && page.kind === "contact"} onPress={() => go({ kind: "contact" })} testID="help-nav-contact" />
        <Text style={[s.caption, s.navHours]}>{hours}</Text>
        <View style={s.navRule} />
        <RailItem label="Privacy policy" icon="key" selected={false} onPress={() => setShowPolicy(true)} testID="help-nav-privacy" />
      </View>
      <View key="main" style={s.main}>
        {page.kind !== "tickets" ? searchBox : null}
        {content}
        <View key="contact">{contactPage}</View>
      </View>
      {policy}
    </View>
  );
}

const s = StyleSheet.create({
  ticketLinks: { flexDirection: "row", gap: 12, flexWrap: "wrap", alignItems: "center" },
  stack: { gap: 14 },
  // With a minimum height from the window, so the dialog doesn't jump as pages change.
  wide: { flexDirection: "row", alignItems: "flex-start", gap: 24 },
  nav: { width: 212, gap: 2, paddingRight: 16, borderRightWidth: 1, borderColor: C.mist },
  navHead: { paddingHorizontal: 10, paddingTop: 14, paddingBottom: 4, textTransform: "uppercase", letterSpacing: 0.6 },
  navRule: { height: 1, backgroundColor: C.mist, marginVertical: 10 },
  navHours: { paddingHorizontal: 10, paddingTop: 4 },
  railItem: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 40, paddingHorizontal: 10, borderRadius: radius.nav },
  railSelected: { backgroundColor: C.slate },
  railLabel: { ...body(500), color: C.paper, fontSize: 14, lineHeight: 21, flex: 1 },
  railLabelOn: { ...body(700), color: C.white },
  main: { flex: 1, minWidth: 0, gap: 18 },
  phoneSearch: { backgroundColor: HOME.panel, fontSize: 16 },
  quickLink: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 44, marginVertical: -8 },
  topics: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  topic: { flexBasis: "47%", flexGrow: 1, padding: 12, gap: 8, minHeight: 54, borderRadius: 13,
    borderColor: HOME.edge, borderWidth: 1, backgroundColor: HOME.panel },
  topicName: { ...TYPE.textSm, ...body(600), color: C.white },
  switcher: { flexDirection: "row", backgroundColor: C.ink, padding: 4, borderRadius: 14, borderWidth: 1, borderColor: HOME.edge },
  choice: { flexDirection: "row", gap: 7, alignItems: "center", justifyContent: "center", minHeight: 44, borderRadius: 10 },
  selected: { backgroundColor: HOME.base },
  phoneGuide: { gap: 12, paddingVertical: 3 },
  divided: { paddingBottom: 13 },
  guideIcon: { ...p.icon, borderRadius: 12, backgroundColor: C.greenTint },
  pressed: { opacity: 0.68 },
  page: { gap: 22 },
  hidden: { display: "none" },
  lead: { gap: 6 },
  title: { ...TYPE.displaySm, color: C.white },
  leadText: { ...TYPE.textMd, color: C.paper, maxWidth: 560 },
  section: { gap: 10 },
  sectionTitle: { ...TYPE.textXs, color: C.sand, textTransform: "uppercase", letterSpacing: 0.6 },
  list: { gap: 8 },
  tiles: { flexDirection: "row", flexWrap: "wrap" },
  tile: { flexDirection: "row", alignItems: "flex-start", gap: 12, padding: 14, backgroundColor: C.head, borderWidth: 1, borderColor: C.mist, borderRadius: radius.block },
  tileWide: { flexGrow: 1, flexBasis: 280, minWidth: 0 },
  tileHover: { borderColor: C.fog, backgroundColor: C.slate },
  tileIcon: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: radius.nav, backgroundColor: C.greenTint },
  tileCopy: { gap: 2, flex: 1, minWidth: 0 },
  tileTitle: { ...body(700), color: C.white, fontSize: 16, lineHeight: 22 },
  tileMeta: { paddingTop: 6 },
  small: { ...TYPE.textSm, color: C.sand },
  caption: { ...TYPE.textXs, color: C.sand },
  question: { backgroundColor: C.head, borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav, overflow: "hidden" },
  questionOpen: { borderColor: C.fog },
  questionHead: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 49, paddingHorizontal: 14, paddingVertical: 9 },
  questionText: { ...body(600), color: C.white, fontSize: 14, lineHeight: 21, flex: 1 },
  answer: { ...TYPE.textSm, color: C.paper, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 14, borderTopWidth: 1, borderColor: C.mist },
  hover: { backgroundColor: C.slate },
  crumb: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingVertical: 4, paddingRight: 8, borderRadius: radius.nav },
  crumbHover: { opacity: 0.8 },
  steps: { gap: 0 },
  step: { flexDirection: "row", gap: 14 },
  rail: { alignItems: "center", width: 28 },
  dot: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: C.slate, borderWidth: 1, borderColor: C.fog },
  dotText: { ...TYPE.textXs, color: C.white },
  line: { width: 1, flex: 1, minHeight: 14, backgroundColor: C.mist, marginVertical: 4 },
  stepText: { ...TYPE.textMd, color: C.paper, flex: 1, paddingTop: 2, paddingBottom: 18 },
  stuck: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, padding: 14, borderRadius: radius.block, borderWidth: 1, borderColor: C.mist, backgroundColor: C.head },
  about: { flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: radius.nav, borderWidth: 1, borderColor: C.mist },
  empty: { padding: 16, gap: 8, alignItems: "flex-start", borderWidth: 1, borderColor: C.mist, borderRadius: radius.nav },
  search: { justifyContent: "center" },
  searchIcon: { position: "absolute", left: 13, zIndex: 1 },
  searchInput: { paddingLeft: 42, paddingRight: 44, backgroundColor: C.head },
  clearSearch: { position: "absolute", right: 6, minWidth: 40, minHeight: 40, alignItems: "center", justifyContent: "center" },
});
