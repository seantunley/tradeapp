import React, { Fragment, useEffect, useRef, useState } from "react";
import { type Context, type Pane } from "./Overview";
import {
  type CostBook,
  type Key,
  type Preferences,
  type Row,
  type Supplier,
  names,
  supplierNames,
  fmt,
  sast,
  usd,
  sum,
  issues,
  providers,
  tasks,
  subtotal,
} from "./model";

type Input = { pane: Pane; asking: boolean; close: () => void; save: (revision: number, p: Preferences) => Promise<string> };
const titles = {
  ...names,
  ai: "AI token costs",
  suppliers: "Paid supplier calls",
  settings: "Budget and exchange rate",
  missing: "Cost coverage",
  method: "How costs work",
  history: "Monthly estimates",
  bills: "Shared accounts",
  trial: "Railway billing trial",
  extras: "Additional services",
};
const guidance = {
  neon: "Check the organisation key and selected projects. Launch and Scale pricing includes compute, storage, restore history, snapshots and outbound data over 500 GB per project. Other branches and add-ons may cost extra.",
  railway:
    "Check workspace and project access. Hobby includes $5 of usage against its $5 monthly minimum, and Pro $20 against $20. The estimate applies this once to the two selected projects. Other projects and temporary credits can change the workspace bill.",
  cloudflare:
    "Check Billing → Subscriptions for Workers and R2. Traffic alone cannot establish the plan. Check Class A and B operations and storage against the shared allowance, then enter TradeApp’s share.",
  postmark:
    "Check the active email connection, plan and shared message allowance. Enter the amount attributable to TradeApp, including any overage.",
  aws: "Enable the optional Cost Explorer reader only after checking query fees. Confirm the Project cost tag is active. A missing or zero reading cannot establish full coverage. Check tax and account credits against Bills.",
};
function Item({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="item between">
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}
function Field({
  label,
  value,
  change,
  required = false,
  min = 0,
  max = 1000000,
}: {
  label: string;
  value?: number | null;
  change: (v: number | null) => void;
  required?: boolean;
  min?: number;
  max?: number;
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        inputMode="decimal"
        step="any"
        min={min}
        max={max}
        defaultValue={value ?? ""}
        required={required}
        placeholder={required ? "Required" : "Unspecified"}
        onChange={(e) => change(e.target.value === "" ? null : Number(e.target.value))}
      />
    </label>
  );
}
function Facts({ r }: { r: Row }) {
  const d = r.data;
  return (
    <>
      <p>{guidance[r.key]}</p>
      {r.state === "kept" ? (
        <div className="notice">
          The last check failed at {sast(r.problem_at)} SAST. The price uses the reading from {sast(r.at)} SAST, for up to
          seven days.
        </div>
      ) : (
        r.state !== "ok" && <div className="notice">{issues[r.state]}. Automatic price excluded.</div>
      )}
      {d.start && <Item label="Reading period" value={d.start + " – " + d.end} />}
      {d.projects?.map((x, i) => (
        <div key={i}>
          <h3>Database {i + 1}</h3>
          <Item label="Compute hours" value={fmt(x.compute_unit_seconds / 3600)} />
          <Item label="Data sent" value={fmt((x.public_network_transfer_bytes ?? 0) / 1e9) + " GB"} />
          <Item
            label="Stored data"
            value={fmt((x.root_branch_bytes_month + (x.child_branch_bytes_month ?? 0)) / 1e9, 4) + " GB-months"}
          />
        </div>
      ))}
      {d.app != null && (
        <>
          <Item label="API resources" value={usd(d.app)} />
          <Item label="Trial resources" value={usd(d.trial)} />
          <Item label="Workspace resources" value={usd(d.workspace)} />
        </>
      )}
      {d.requests != null && (
        <>
          <Item label="Worker requests" value={fmt(d.requests, 0)} />
          <Item label="Peak day" value={fmt(d.peak ?? 0, 0)} />
          <Item label="Worker errors" value={d.errors} />
          <Item
            label="R2 bucket peaks"
            value={d.r2 ? fmt(d.r2.peak_gb, 4) + " GB across " + d.r2.buckets : "Unavailable"}
          />
          <Item label="R2 operations" value={d.r2 ? fmt(d.r2.operations, 0) : "Unavailable"} />
        </>
      )}
      {d.sent != null && <Item label="Emails sent" value={fmt(d.sent, 0)} />}
      {d.usage != null && <Item label="Tagged usage" value={usd(d.usage)} />}
      <Item label="Plan" value={r.plan ?? "Unconfirmed"} />
      <Item label="Calculated monthly USD" value={usd(r.base)} />
    </>
  );
}
function Tokens({ b, edit, set }: { b: CostBook; edit: Preferences; set: (p: Preferences) => void }) {
  const a = b.ai;
  const [requests, setRequests] = useState<number | null>(null),
    [input, setInput] = useState<number | null>(null),
    [output, setOutput] = useState<number | null>(null);
  const rates = (input != null && input > 100000 ? b.long_text_rates : b.text_rates)[edit.production_model];
  const planning =
    requests != null && input != null && output != null
      ? (requests * (input * rates[0] + output * rates[2])) / 1e6
      : null;
  return (
    <>
      <p>
        {b.commercial
          ? "Production runs on metered API calls only."
          : "Current spend includes measured API usage and your allocated subscription fee."}{" "}
        The forecast prices text calls at the selected API rate. Licence-disc images stay on Gemini; inspection voice retains its separate duration rate.
      </p>
      <Item label="Current API estimate per month" value={usd(a.monthly)} />
      <Item label="Production API estimate per month" value={usd(a.production)} />
      <Item label="Calls missing usage" value={a.missing} />
      {a.groups.length ? (
        <small>
          Measured since {a.start} UTC · {fmt(a.elapsed ?? 0, 1)} days so far. Forecasts use saved settings.
        </small>
      ) : (
        <div className="notice">
          No tokens recorded this month. Earlier request counts cannot establish token spend. Try the calculator
          below.
        </div>
      )}
      <h3>Production assumptions</h3>
      <label>
        Text API model
        <select
          value={edit.production_model}
          onChange={(e) => set({ ...edit, production_model: e.target.value })}
        >
          {Object.keys(b.text_rates).map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </label>
      <small>
        USD per million tokens · {usd(rates[0])} input · {usd(rates[1])} cache read · {usd(rates[2])} output
      </small>
      <Field
        label="Production volume multiplier"
        value={edit.volume}
        min={0.001}
        max={10000}
        required
        change={(x) => set({ ...edit, volume: x ?? 1 })}
      />
      {!b.commercial && (
        <Field
          label="Development subscription share in USD per month"
          value={edit.subscription}
          change={(x) => set({ ...edit, subscription: x })}
        />
      )}
      <p>
        When switching models, the forecast prices all input at the standard rate and assumes no cache hits. The
        multiplier applies to all AI and paid supplier calls. Other cloud usage stays unchanged. Saving changes the forecast only.
      </p>
      <h3>Text API calculator</h3>
      {edit.production_model === "claude-haiku-5-5" && (
        <small>Inputs above 100,000 tokens use the long prompt rate.</small>
      )}
      <small>Enter a separate scenario. These figures are never added to the measured total.</small>
      <Field label="Calls per month" change={setRequests} />
      <Field label="Average input tokens per call" change={setInput} />
      <Field label="Average output tokens per call" change={setOutput} />
      <Item label="Monthly text API estimate" value={usd(planning)} />
      {planning != null && <Item label="Rand equivalent" value={"R" + fmt(planning * edit.fx)} />}
      <h3>Usage by model and task</h3>
      {a.groups.map((g, i) => (
        <details key={i}>
          <summary>
            {tasks[g.purpose] ?? "Other"} · {g.model} · {usd(g.actual)}
          </summary>
          <Item label={providers[g.provider] ?? "Other"} value={fmt(g.calls, 0) + " calls"} />
          {g.web_search_calls != null ? <Item label="Web searches included" value={fmt(g.web_search_calls, 0)} /> : null}
          {g.purpose === "inspection_live" ? <>
            <Item label="Confirmed voice minutes" value={fmt((g.seconds ?? 0) / 60)} />
            <Item label="Active / standby minutes" value={fmt((g.active_seconds ?? 0) / 60) + " / " + fmt((g.paused_seconds ?? 0) / 60)} />
            <Item label="Unclassified minutes" value={fmt((g.unclassified_seconds ?? 0) / 60)} />
            <small>Audio-only estimate at $0.05 active / $0.02 standby per minute. Unclassified time is estimated at the active rate; missing final usage is excluded.</small>
          </> : <>
          <Item label="Uncached input" value={fmt(g.input, 0)} />
          <Item label="Cache reads" value={fmt(g.cached, 0)} />
          <Item label="Cache writes · 5 min / 1 hour" value={fmt(g.write5, 0) + " / " + fmt(g.write60, 0)} />
          <Item label="Output including reported reasoning" value={fmt(g.output, 0)} />
          </>}
          <Item label="API cost to date" value={usd(g.actual)} />
          <Item label="Equivalent production calls at 1×" value={usd(g.production)} />
          <Item label="Missing readings" value={g.missing} />
          {g.rates && (
            <small>
              Per million · input {usd(g.rates[0])} · cache reads {usd(g.rates[1])} · output {usd(g.rates[2])} ·
              writes {usd(g.rates[3])} / {usd(g.rates[4])}
            </small>
          )}
        </details>
      ))}
      <p>
        Unpriced models and missing counts are excluded. Subscription calls carry no current per-token charge.
        Rate cards use standard public pricing before negotiated discounts and special tiers.
      </p>
    </>
  );
}
function Suppliers({ b, edit, set }: { b: CostBook; edit: Preferences; set: (p: Preferences) => void }) {
  const s = b.suppliers;
  if (!s) return <p>This server does not count supplier calls yet.</p>;
  const price = (key: Supplier, x: number | null) => {
    const supplier_prices = { ...edit.supplier_prices };
    if (x == null) delete supplier_prices[key];
    else supplier_prices[key] = x;
    set({ ...edit, supplier_prices });
  };
  return (
    <>
      <p>
        Enter what each supplier charges for one answered call, in rand before VAT. Calls without an answer are shown
        and not charged. Add a fixed monthly fee under Additional services.
      </p>
      <Item label="Spent this month" value={"R" + fmt(s.spent * b.preferences.fx) + " · " + usd(s.spent)} />
      <Item label="Estimate per month" value={s.monthly == null ? "—" : "R" + fmt(s.monthly * b.preferences.fx) + " · " + usd(s.monthly)} />
      <small>
        {s.from
          ? "Counted since " + s.from + " UTC. Earlier calls are not included."
          : "No paid call has been recorded this month."}
      </small>
      {s.rows.map((r) => (
        <Fragment key={r.key}>
          <h3>{supplierNames[r.key]}</h3>
          <Item
            label={fmt(r.answered, 0) + " answered · " + fmt(r.failed, 0) + " without an answer"}
            value={r.spent == null ? "Price needed" : "R" + fmt(r.spent * b.preferences.fx)}
          />
          <Field
            label={"Rand per " + (r.key === "sms" ? "message" : "call")}
            value={edit.supplier_prices?.[r.key]}
            change={(v) => price(r.key, v)}
          />
        </Fragment>
      ))}
      <p>
        A reply that says no value or record exists counts as answered, because the supplier did the lookup. Compare
        the counts with each invoice. A long SMS can use more than one credit.
      </p>
    </>
  );
}
export default function Inspector({ pane, asking, close, save, b, prod, trial, money, open }: Input & Context) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [initial] = useState(b);
  const [edit, set] = useState(initial.preferences);
  const [error, report] = useState(""),
    [busy, pending] = useState(false);
  const r = b.rows.find((x) => x.key === pane);
  const view = subtotal(b, prod, trial);
  const adjustable = !!r || ["settings", "ai", "extras", "trial"].includes(pane) || (pane === "suppliers" && !!b.suppliers);
  // A modal dialog covers everything else on the page, the passkey or code check too. It steps aside while that is
  // open; what was typed stays.
  useEffect(() => {
    const d = dialog.current;
    if (!d || asking) return;
    d.showModal();
    return () => d.close();
  }, [asking]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!adjustable || busy) return;
    pending(true);
    try {
      const msg = await save(initial.revision, edit);
      if (msg) report(msg);
      else close();
    } catch {
      report("Save not confirmed. Reload before continuing.");
    } finally {
      pending(false);
    }
  }
  const setAmount = (key: Key, x: number | null) => {
    const overrides = { ...edit.overrides };
    if (x == null) delete overrides[key];
    else overrides[key] = x;
    set({ ...edit, overrides });
  };
  return (
    <dialog
      ref={dialog}
      aria-labelledby="cost-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form onSubmit={submit}>
        <div className="cap between">
          <h2 id="cost-title">{titles[pane]}</h2>
          <button type="button" aria-label="Close" disabled={busy} onClick={close}>
            ×
          </button>
        </div>
        <fieldset className="inner" disabled={busy} style={{ border: 0, minWidth: 0, margin: 0 }}>
          {pane === "ai" && <Tokens b={b} edit={edit} set={set} />}
          {pane === "suppliers" && <Suppliers b={b} edit={edit} set={set} />}
          {pane === "settings" && (
            <>
              <Field
                label="Monthly budget in rand"
                value={edit.budget}
                change={(v) => set({ ...edit, budget: v })}
              />
              <Field
                label="Rand per US dollar"
                required
                min={0.0001}
                max={10000}
                value={edit.fx}
                change={(v) => set({ ...edit, fx: v ?? 1 })}
              />
              <p>
                Conversion starts with the 15 Dec 2026 reference rate. Enter the exchange rate on your card
                statement. There is no live FX feed.
              </p>
            </>
          )}
          {r && (
            <>
              <Facts r={r} />
              {r.key === "neon" && (
                <Field
                  label={"USD per compute unit hour" + (r.plan === "Scale" ? " (0.106 uses the Scale rate of 0.222)" : "")}
                  value={edit.neon_rate}
                  required
                  change={(v) => set({ ...edit, neon_rate: v ?? 0 })}
                />
              )}
              {(["cloudflare", "postmark", "aws"] as Key[]).includes(r.key) && (
                <label>
                  Confirmed plan
                  <input
                    maxLength={50}
                    defaultValue={r.plan ?? ""}
                    onChange={(e) => {
                      const plans = { ...edit.plans };
                      if (e.target.value.trim()) plans[r.key] = e.target.value.trim();
                      else delete plans[r.key];
                      set({ ...edit, plans });
                    }}
                  />
                </label>
              )}
              <Field
                label="Override monthly TradeApp cost in USD"
                value={edit.overrides[r.key]}
                change={(v) => setAmount(r.key, v)}
              />
              <small>
                A manual amount replaces the estimate until cleared. Enter zero only when confirmed. Provider
                readings continue in the background.
              </small>
            </>
          )}
          {pane === "missing" && (
            <>
              {b.rows
                .filter((x) => x.usd == null)
                .map((x) => (
                  <div key={x.key}>
                    <h3>
                      {names[x.key]} · {issues[x.state] || "Price needed"}
                    </h3>
                    <p>{guidance[x.key]}</p>
                    <button type="button" onClick={() => open(x.key)}>
                      Review {names[x.key]}
                    </button>
                  </div>
                ))}
              {view.missingAI && (
                <>
                  <p>
                    Some token counts, rates or the subscription share are unknown. Unpriced calls are excluded.
                  </p>
                  <button type="button" onClick={() => open("ai")}>
                    Review AI
                  </button>
                </>
              )}
              {view.missingSuppliers && (
                <>
                  <p>Some suppliers answered calls this month and have no price. Those calls are excluded.</p>
                  <button type="button" onClick={() => open("suppliers")}>
                    Review supplier prices
                  </button>
                </>
              )}
              {trial && b.trial == null && (
                <button type="button" onClick={() => open("trial")}>
                  Review trial
                </button>
              )}
            </>
          )}
          {pane === "trial" && (
            <>
              <p>
                Enter only the extra cost of running the trial alongside the API. The automatic estimate applies
                one shared Railway minimum.
              </p>
              <Field
                label="Trial increment in USD"
                value={edit.trial_usd}
                change={(v) => set({ ...edit, trial_usd: v })}
              />
            </>
          )}
          {pane === "method" && (
            <>
              <p>
                Costs project the last complete provider days across {b.days} days in {b.month}. AI uses
                month-to-date responses from the first measured day, up to this hour. No historical tokens are
                inferred.
              </p>
              <p>
                A failed check is tried again twice, an hour apart. Until it works, the last good reading is used for
                up to seven days and marked. Totals exclude tax and unpriced rows. A manual override persists until
                you clear it. Monthly history keeps the latest saved estimate per month, and a failed check never
                removes a service from it.
              </p>
              <p>
                The API forecast replaces current AI charges. It keeps infrastructure at current usage. The
                billing trial adds only the incremental Railway charge.
              </p>
            </>
          )}
          {pane === "bills" && (
            <>
              <p>
                These figures cover the provider window and include unrelated projects. They are never added to
                the subtotal as separate charges.
              </p>
              {b.rows
                .filter((x) => x.key === "railway")
                .map((x) => (
                  <div key={x.key}>
                    <h3>{names[x.key]}</h3>
                    <Facts r={x} />
                  </div>
                ))}
            </>
          )}
          {pane === "history" && (
            <>
              <p>
                Latest monthly forecast, including the selected AI and trial options at each month&apos;s saved
                exchange rate. These are estimates, not paid invoices.
              </p>
              {Object.entries(b.history)
                .reverse()
                .map(([m, x]) => {
                  const api = prod ? x.production : x.ai;
                  const total =
                    x.total + (api ?? 0) + (x.suppliers ?? 0) * (prod ? (x.volume ?? 1) : 1) + (prod ? 0 : (x.subscription ?? 0)) + (trial ? (x.trial ?? 0) : 0);
                  return (
                    <div key={m}>
                      <Item
                        label={m}
                        value={!total && x.missing ? "No figure" : "R" + fmt(total * x.fx) + " · " + usd(total)}
                      />
                      <small>
                        AI {usd(api)} · Suppliers {usd(x.suppliers)} · {x.at.slice(0, 10)}
                        {x.missing || x.partial || x.supplier_gaps || api == null || (trial && x.trial == null)
                          ? " · Partial"
                          : ""}
                      </small>
                    </div>
                  );
                })}
              {!Object.keys(b.history).length && <p>Waiting for the first snapshot or saved edit.</p>}
            </>
          )}
          {pane === "extras" && (
            <>
              <p>Use this for additional monthly services. Enter only the portion assigned to TradeApp.</p>
              {edit.extras.map((x, i) => (
                <div key={i}>
                  <label>
                    Service name
                    <input
                      value={x.name}
                      required
                      maxLength={50}
                      onChange={(e) =>
                        set({
                          ...edit,
                          extras: edit.extras.map((o, j) => (j === i ? { ...o, name: e.target.value } : o)),
                        })
                      }
                    />
                  </label>
                  <label>
                    Monthly USD
                    <input
                      type="number"
                      required
                      min={0}
                      step="any"
                      max={1000000}
                      value={Number.isFinite(x.usd) ? x.usd : ""}
                      onChange={(e) =>
                        set({
                          ...edit,
                          extras: edit.extras.map((o, j) =>
                            j === i ? { ...o, usd: e.target.valueAsNumber } : o,
                          ),
                        })
                      }
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => set({ ...edit, extras: edit.extras.filter((_, j) => j !== i) })}
                  >
                    Remove service
                  </button>
                </div>
              ))}
              <button
                className="under"
                type="button"
                disabled={edit.extras.length >= 20}
                onClick={() => set({ ...edit, extras: [...edit.extras, { name: "", usd: NaN }] })}
              >
                Add monthly service
              </button>
            </>
          )}
        </fieldset>
        <div className="actions flex">
          {error && (
            <div role="alert" className="saveError">
              {error}
            </div>
          )}
          <div className="spacer" />
          <button type="button" disabled={busy} onClick={close}>
            {adjustable ? "Cancel" : "Done"}
          </button>
          {adjustable && (
            <button className="accent" disabled={busy} type="submit">
              {busy ? "Saving…" : "Save changes"}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}
