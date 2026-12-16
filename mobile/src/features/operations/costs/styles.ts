// Scoped to the cost surface, including native DOM views.
export const styles = `
:where(.running-costs) *{box-sizing:border-box}
.running-costs{margin:0;color:#f3f6f7;background:#0d1012;font:16px/1.43 CostSchibsted,Arial,sans-serif;font-variant-numeric:proportional-nums;--line:#2c3338;--mut:#a5b0b9;--green:#48dfaf;--gold:#ffcb78;--panel:#161b1f;color-scheme:dark}
:where(.running-costs) h1,:where(.running-costs) h2,:where(.running-costs) h3,:where(.running-costs) p{margin:0}
:where(.running-costs) h1{font-size:32px;letter-spacing:-1.35px;line-height:1.25}
:where(.running-costs) h2{font-size:18px;letter-spacing:-.4px}
:where(.running-costs) h3{font-size:16px}
:where(.running-costs) small,:where(.running-costs) .meta{font-size:13px;color:var(--mut);font-weight:450}
:where(.running-costs) small{display:block}
:where(.running-costs) b{font-weight:650}
:where(.running-costs) button,:where(.running-costs) input,:where(.running-costs) select{font:inherit;color:inherit}
:where(.running-costs) button{display:inline-flex;justify-content:center;align-items:center;gap:8px;cursor:pointer;background:#20262b;font-size:14px;font-weight:600;border:1px solid #363f46;border-radius:8px;padding:9px 14px;transition:background .12s}
:where(.running-costs) button:hover{background:#303940}
:where(.running-costs) button:focus-visible,:where(.running-costs) a:focus-visible,:where(.running-costs) input:focus,:where(.running-costs) select:focus{outline:2px solid var(--green);outline-offset:2px}
:where(.running-costs) svg{vertical-align:middle;flex-shrink:0}
:where(.running-costs) header{border-bottom:1px solid var(--line);background:#13171a}
:where(.running-costs) .wrap{width:min(1320px,93%);margin:auto}
:where(.running-costs) .line,:where(.running-costs) .flex,:where(.running-costs) .between{display:flex;align-items:center;gap:12px}
:where(.running-costs) .between{justify-content:space-between}
:where(.running-costs) .line{height:73px}
:where(.running-costs) .logo{width:153px;display:block}
:where(.running-costs) .divider{height:26px;width:1px;background:var(--line);margin:0 7px}
:where(.running-costs) .spacer{flex:1}
:where(.running-costs) .lock{color:var(--mut);font-size:14px}
:where(.running-costs) .lock svg{margin-right:6px}
:where(.running-costs) .switch{background:#0e1215;padding:3px;display:inline-flex;gap:2px;border-radius:9px;border:1px solid var(--line)}
:where(.running-costs) .switch button{padding:6px 13px;border:0;background:none;color:var(--mut);border-radius:6px}
:where(.running-costs) .switch button[aria-pressed=true]{color:white;background:#313a40;box-shadow:0 1px 3px #0006}
:where(.running-costs) .switch button:hover{color:white}
:where(.running-costs) .accent{background:var(--green);color:#062c23;border-color:transparent}
:where(.running-costs) .accent:hover{background:#73ecc6}
:where(.running-costs) .top{margin:26px 0 22px}
:where(.running-costs) .top p{color:var(--mut);font-size:14px;margin-top:5px}
:where(.running-costs) .cards{display:grid;grid-template-columns:1fr 1.33fr 1fr;gap:16px}
:where(.running-costs) .box{border-radius:14px;background:var(--panel);border:1px solid var(--line);overflow:hidden}
:where(.running-costs) .cards .box{padding:21px 22px;display:flex;flex-direction:column;gap:12px}
:where(.running-costs) .hero{background:linear-gradient(128deg,#18302d,#151c1f 72%);border-color:#2c453f}
:where(.running-costs) .hero .big{font-size:clamp(32px,3.05vw,46px);letter-spacing:-1.9px;line-height:1.2;font-weight:680;overflow-wrap:anywhere}
:where(.running-costs) .green,:where(.running-costs) a{color:var(--green)}
:where(.running-costs) .gold{color:var(--gold)}
:where(.running-costs) .key{display:inline-flex;align-items:center;gap:7px;color:#ced7dc;font-size:14px;font-weight:570}
:where(.running-costs) .hero .key{color:#8be7cd}
:where(.running-costs) .key svg{color:inherit}
:where(.running-costs) .track{display:flex;gap:3px;margin:6px 0 0;height:8px;border-radius:4px;overflow:hidden;background:#293539}
:where(.running-costs) .track i{height:100%;border-radius:2px}
:where(.running-costs) .base{margin-top:auto;font-size:14px;color:#bcc7cd}
:where(.running-costs) .cash{font-size:24px;font-weight:660;letter-spacing:-.6px}
:where(.running-costs) .muted{color:var(--mut)}
:where(.running-costs) .soft{background:none;border:0;padding:0;color:var(--green);font-weight:600;border-radius:3px}
:where(.running-costs) .soft:hover{background:none;text-decoration:underline}
:where(.running-costs) .status{display:inline-flex;align-items:center;gap:5px;color:#a4d2ff;background:#20303f;font-size:13px;font-weight:560;border-radius:5px;padding:4px 8px;white-space:nowrap}
:where(.running-costs) .status.warn{color:var(--gold);background:#352c20}
:where(.running-costs) .status.ok{color:#72dfbd;background:#19372f}
:where(.running-costs) .status.neutral{color:#c9cfd4;background:#293036}
:where(.running-costs) .chart{height:112px;display:flex;gap:4px;background:repeating-linear-gradient(to bottom,#2a3236 0,#2a3236 1px,transparent 1px,transparent 29px);margin:2px 0 0}
:where(.running-costs) .bar{flex:1;min-width:0;height:100%;flex-direction:column;justify-content:end;gap:6px;background:none;border:0;padding:0 0 1px;color:var(--mut);font-size:12px;position:relative}
:where(.running-costs) .bar i{display:block;border-radius:4px 4px 1px 1px;width:74%;max-width:32px;background:#467d72}
:where(.running-costs) .bar.hot i,:where(.running-costs) .bar:hover i,:where(.running-costs) .bar:focus i{background:var(--green)}
:where(.running-costs) .bar:hover{background:#ffffff08}
:where(.running-costs) .hint{font-size:13px;color:var(--mut);min-height:19px}
:where(.running-costs) .alert{background:linear-gradient(145deg,#22211e,#191c1f 70%);border-color:#40392d!important}
:where(.running-costs) .alert p{font-size:14px;color:#c6cdd1;line-height:1.55}
:where(.running-costs) .alert .key{color:var(--gold)}
:where(.running-costs) .alert h2{font-size:21px}
:where(.running-costs) .grid{margin-top:18px}
:where(.running-costs) .gridhead{padding:16px 22px}
:where(.running-costs) .gridhead button{padding:7px 12px}
:where(.running-costs) .col{display:grid;align-items:center;gap:15px;grid-template-columns:1.18fr .8fr 1.85fr .83fr .9fr 27px;padding:12px 22px}
:where(.running-costs) .titles{background:#111619;color:var(--mut);font-size:13px;border-block:1px solid var(--line);font-weight:560;padding-block:10px}
:where(.running-costs) .row{width:100%;background:none;border:0;border-radius:0;text-align:left;font-size:15px;font-weight:500;min-height:63px}
:where(.running-costs) .row+.row{border-top:1px solid var(--line)}
:where(.running-costs) .row:hover{background:#20282d}
:where(.running-costs) .provider{font-weight:640;font-size:16px;min-width:0;overflow-wrap:anywhere}
:where(.running-costs) .brand{width:34px;height:34px;display:grid;place-items:center;flex-shrink:0;background:#0d1114;border:1px solid #343c41;border-radius:9px}
:where(.running-costs) .brand svg{width:24px;height:24px}
:where(.running-costs) .plan{color:#e3e7e9;font-size:14px;overflow-wrap:anywhere}
:where(.running-costs) .evidence{font-size:14px;color:#ccd4d9;font-weight:480;overflow-wrap:anywhere}
:where(.running-costs) .num{text-align:right;font-weight:660;font-size:16px}
:where(.running-costs) .titles .num{font:inherit}
:where(.running-costs) .edit{text-align:right;color:var(--mut)}
:where(.running-costs) .foot{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 2px 26px;color:var(--mut);font-size:13px}
:where(.running-costs) .foot button{font-size:13px;color:#c4d3da}
:where(.running-costs) .tiny{padding:9px}
:where(.running-costs) .under{margin-top:4px}
:where(.running-costs) .bottom{border-top:1px solid var(--line);padding:13px 22px;font-size:14px;color:var(--mut)}
:where(.running-costs) .bottom b{color:white}
:where(.running-costs) .budget{padding-top:3px}
:where(.running-costs) dialog{inset:0 0 0 auto;margin:0;width:min(486px,100%);max-width:100%;height:100dvh;max-height:none;background:#151a1e;color:inherit;padding:0;border:none;border-left:1px solid #394045;box-shadow:-14px 0 55px #0006}
:where(.running-costs) dialog::backdrop{background:#030608a8;backdrop-filter:blur(2px)}
.running-costs:has(dialog[open]){overflow:hidden}
:where(.running-costs) form{display:flex;flex-direction:column;min-height:100%}
:where(.running-costs) .cap,:where(.running-costs) .actions{padding:18px 23px;background:#171c20;position:sticky;z-index:2}
:where(.running-costs) .cap{top:0;border-bottom:1px solid var(--line)}
:where(.running-costs) .actions{bottom:0;margin-top:auto;border-top:1px solid var(--line)}
:where(.running-costs) .inner{padding:22px}
:where(.running-costs) .inner p,:where(.running-costs) .inner li{font-size:15px;color:#c4cdd3;line-height:1.58;margin:9px 0}
:where(.running-costs) .inner h3{margin:22px 0 9px}
:where(.running-costs) .inner h3:first-child{margin-top:0}
:where(.running-costs) .item{font-size:14px;padding:10px 0;border-bottom:1px solid var(--line);color:#c4cdd3}
:where(.running-costs) .item b{color:white;text-align:right}
:where(.running-costs) .inner a{font-size:14px}
:where(.running-costs) .inner .cash{margin:5px 0 13px}
:where(.running-costs) label{display:block;font-size:14px;font-weight:570;color:#ebeff1;margin:16px 0 6px}
:where(.running-costs) input,:where(.running-costs) select{display:block;background:#0e1316;border:1px solid #39434a;width:100%;border-radius:7px;padding:10px 12px;font-size:16px}
:where(.running-costs) input[type=checkbox]{width:19px;height:19px;accent-color:#48dfaf}
:where(.running-costs) .check{display:flex;gap:9px;align-items:center}
:where(.running-costs) .inner ul{padding-left:19px}
:where(.running-costs) .danger{color:#f69494}
:where(.running-costs) .notice{padding:12px 14px;border-radius:9px;background:#212b2b;font-size:14px;color:#cfdce0;margin:14px 0}
:where(.running-costs) .float{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:#e1f5ef;color:#0c3228;border-radius:8px;padding:12px 18px;font-size:14px;z-index:4;box-shadow:0 4px 18px #0006}
:where(.running-costs) .inner .brand{height:42px;width:42px}

@media(max-width:1100px){:where(.running-costs) .cards{grid-template-columns:1fr 1.22fr}
:where(.running-costs) .cards .alert{grid-column:1/-1;display:grid;grid-template-columns:auto 1fr auto;gap:5px 24px;align-items:center}
:where(.running-costs) .alert .key{grid-column:1}
:where(.running-costs) .alert h2{grid-column:1;grid-row:2}
:where(.running-costs) .alert p{grid-column:2;grid-row:1/3}
:where(.running-costs) .alert .base{grid-column:3;grid-row:1/3;margin:0}
:where(.running-costs) .col{grid-template-columns:1.1fr .76fr 1.45fr .78fr .83fr 20px;gap:10px;padding-inline:15px}
:where(.running-costs) .wrap{width:95%}
:where(.running-costs) .provider{font-size:15px;gap:8px}
}

@media(max-width:850px){:where(.running-costs) :is(.caption,.lock,.divider,.titles,.edit){display:none}
:where(.running-costs) .row{grid-template-columns:minmax(0,1fr) auto;gap:5px 10px;padding:14px 16px}
:where(.running-costs) .row .provider{grid-row:1;grid-column:1}
:where(.running-costs) .row .plan{grid-row:2;grid-column:1;padding-left:42px}
:where(.running-costs) .row .num{grid-row:1;grid-column:2}
:where(.running-costs) .row .tag{text-align:right;grid-row:2;grid-column:2}
:where(.running-costs) .row .evidence{grid-column:1/-1;margin-top:4px;font-size:13px}
:where(.running-costs) .cards .alert{display:flex}
:where(.running-costs) .alert .base{margin-top:0}
:where(.running-costs) .top{flex-wrap:wrap}
:where(.running-costs) .foot{flex-wrap:wrap}
:where(.running-costs) .gridhead{border-bottom:1px solid var(--line)}
:where(.running-costs) .cards{gap:12px}
:where(.running-costs) .line{gap:7px}
:where(.running-costs) .cards .box{padding:18px}
:where(.running-costs) .hero .big{font-size:35px}
:where(.running-costs) .gridhead{padding:15px}
}

@media(max-width:680px){:where(.running-costs) .wrap{width:92%}
:where(.running-costs) .cards{grid-template-columns:1fr}
:where(.running-costs) .logo{width:119px}
:where(.running-costs) .line{height:64px}
:where(.running-costs) .switch button{font-size:13px;padding:6px 9px}
:where(.running-costs) .hide{display:none}
:where(.running-costs) .tiny,:where(.running-costs) .dl{padding:8px}
:where(.running-costs) .top{margin:19px 0 14px;gap:15px}
:where(.running-costs) h1{font-size:28px}
:where(.running-costs) .cards .box{gap:9px}
:where(.running-costs) .alert h2{font-size:19px}
:where(.running-costs) .grid{margin-top:12px}
:where(.running-costs) .bottom{padding:14px 16px}
:where(.running-costs) .bottom .soft{white-space:nowrap}
:where(.running-costs) .foot{gap:8px}
:where(.running-costs) .gridhead h2{font-size:17px}
:where(.running-costs) .gridhead button{padding:7px 9px}
:where(.running-costs) .row .num{font-size:15px}
:where(.running-costs) .line .switch button{padding:6px 7px}
:where(.running-costs) .float{width:90%}
:where(.running-costs) .hero .big{font-size:38px}
:where(.running-costs) .top .switch{width:100%}
:where(.running-costs) .top .switch button{flex:1}
:where(.running-costs) .bar{font-size:12px}
:where(.running-costs) .brand{height:30px;width:30px}
:where(.running-costs) .row .plan{padding-left:38px}
}

@media(max-width:380px){:where(.running-costs) .logo{width:96px}
:where(.running-costs) .wrap{width:95%}
:where(.running-costs) .line{gap:4px}
:where(.running-costs) .gridhead h2{font-size:15px}
:where(.running-costs) .row{padding:12px}
:where(.running-costs) .cards .box{padding:15px}
:where(.running-costs) .row .plan{padding-left:0}
:where(.running-costs) .bottom{flex-wrap:wrap}
}
.running-costs{overflow:auto;height:100%;min-height:0;flex:1;width:100%;height:100dvh;text-align:left}
.running-costs button{font-family:inherit;line-height:1.35}
.running-costs dialog{position:fixed}
.running-costs .wrap{max-width:none;width:94%}
.running-costs .item b{overflow-wrap:anywhere}
.running-costs .btnBack{color:#d3dadd}
.running-costs .row .num{overflow-wrap:anywhere}
.running-costs .saveError{font-size:14px;color:var(--gold);padding:10px}
.running-costs .chart{position:relative}
.running-costs .actions{flex-wrap:wrap}
.running-costs .actions .saveError{width:100%}
.running-costs .soft:disabled{color:#adb8bf}
.running-costs .bar{justify-content:flex-end}
.running-costs button:disabled{cursor:default;opacity:.75}
.running-costs .cards .empty{flex:1;align-content:center;color:var(--mut);font-size:15px}
.running-costs .brand{color:#e6eced}
.running-costs .hero .big{font-size:clamp(30px,3vw,44px)}
.running-costs .line{flex-wrap:wrap;gap:8px}
.running-costs .inner{overflow-wrap:anywhere}
.running-costs .inner summary{margin-top:12px;cursor:pointer}
.running-costs .foot .flex{flex-wrap:wrap}
.running-costs .top .switch button{white-space:nowrap}
.running-costs .bar.selected i{background:#90f3d5}
.running-costs .under,.running-costs .bottom{flex-wrap:wrap}
.running-costs .bottom .soft{white-space:normal;text-align:left;min-width:0;overflow-wrap:anywhere}
.running-costs .track i{display:block}
.running-costs .actions button{padding:9px 12px}
@media(max-width:750px){.running-costs .line{height:auto;padding-block:10px}
.running-costs .logo{width:94px}
.running-costs .switch button{padding:6px 7px}
.running-costs .line .btnBack{padding-inline:6px}
.running-costs .line .tiny{padding:7px}
.running-costs .line{gap:5px}
.running-costs .row .num{max-width:140px}
.running-costs .card .big{font-size:32px}
}
@media(max-width:385px){.running-costs .logo{display:none}
.running-costs .row .num{max-width:118px}
}
`;
