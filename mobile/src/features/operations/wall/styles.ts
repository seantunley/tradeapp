// Units belong to the wall viewport. Never change the app root font or other routes.
export const styles = `
.ops-noc{--u:clamp(12px,min(.9375vw,1.666667vh),38px);--bg:#0b0e11;--surface:#14181c;--line:#2b3137;--line2:#262d33;--white:#f1f5f8;--grey:#98a6b1;--muted:#9daab6;--red:#ff7180;--amber:#ffc066;--green:#49dda8;--blue:#75bbff;--button:#20262c;color-scheme:dark}
:where(.ops-noc) *{box-sizing:border-box}
.ops-noc,:where(.ops-noc) button,:where(.ops-noc) input,:where(.ops-noc) textarea{font:500 1rem/1.35 NocSchibsted,system-ui,sans-serif;font-variant-numeric:tabular-nums;color:var(--white);letter-spacing:-.015em}
.ops-noc{margin:0;background:var(--bg);-webkit-font-smoothing:antialiased}
:where(.ops-noc) button{border:0;padding:0;background:transparent;text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:background-color .15s,border-color .15s}
:where(.ops-noc) button:hover{background-color:#ffffff08}
:where(.ops-noc) button:focus-visible,:where(.ops-noc) input:focus-visible,:where(.ops-noc) textarea:focus-visible{outline:.14rem solid var(--blue);outline-offset:-.16rem;border-radius:.3rem;z-index:2}
:where(.ops-noc) button:disabled{cursor:default;opacity:.5}
:where(.ops-noc) b,:where(.ops-noc) strong,:where(.ops-noc) h2,:where(.ops-noc) h3,:where(.ops-noc) h4{font-weight:660;margin:0;letter-spacing:-.025em}
:where(.ops-noc) p{margin:0}
:where(.ops-noc) small{display:block;font-size:.8rem;color:var(--muted);font-weight:500;letter-spacing:0}
:where(.ops-noc) svg{display:block;flex-shrink:0}
:where(.ops-noc) .ico{width:1.12rem;height:1.12rem;vertical-align:middle}
:where(.ops-noc) .white{color:var(--white)}:where(.ops-noc) .green{color:var(--green)}:where(.ops-noc) .blue{color:var(--blue)}:where(.ops-noc) .amber{color:var(--amber)}:where(.ops-noc) .red{color:var(--red)}:where(.ops-noc) .grey{color:var(--grey)}:where(.ops-noc) .muted{color:var(--muted)}
:where(.ops-noc) [hidden]{display:none!important}
:where(.ops-noc) .app{height:100vh;height:100dvh;min-height:59rem;display:grid;grid-template-rows:4.85rem minmax(0,1fr)}
:where(.ops-noc) header,:where(.ops-noc) .identity,:where(.ops-noc) .tools,:where(.ops-noc) .noc,:where(.ops-noc) .headline,:where(.ops-noc) .pick,:where(.ops-noc) .panelhead,:where(.ops-noc) h2,:where(.ops-noc) .light,:where(.ops-noc) .tbtn,:where(.ops-noc) .metric .mlab,:where(.ops-noc) .stat,:where(.ops-noc) .name,:where(.ops-noc) .node,:where(.ops-noc) .key,:where(.ops-noc) .key span,:where(.ops-noc) .casetop,:where(.ops-noc) .follow,:where(.ops-noc) .primary,:where(.ops-noc) .btnrow,:where(.ops-noc) .flag,:where(.ops-noc) .subtitle,:where(.ops-noc) .tag,:where(.ops-noc) .choices button,:where(.ops-noc) .insHead,:where(.ops-noc) .jump,:where(.ops-noc) .step,:where(.ops-noc) .close,:where(.ops-noc) .actionbar,:where(.ops-noc) .search{display:flex;align-items:center}
:where(.ops-noc) header{padding:0 1.19rem;background:#101317;border-bottom:1px solid var(--line);justify-content:space-between;gap:.9rem;position:relative;z-index:4}
:where(.ops-noc) .identity{gap:1.08rem}
:where(.ops-noc) .logo{width:8.9rem;display:block}
:where(.ops-noc) .seam{height:2.18rem;width:1px;background:#414950}
:where(.ops-noc) .noc{align-items:flex-start;flex-direction:column;gap:.13rem;line-height:1.24}
:where(.ops-noc) .noc b{font-size:1.25rem;font-weight:710}
:where(.ops-noc) .noc span{font-size:.77rem}
:where(.ops-noc) .headline{padding:.38rem .66rem;gap:.77rem;border-radius:.62rem}
:where(.ops-noc) .emblem,:where(.ops-noc) .stand,:where(.ops-noc) .dsymbol{display:grid;place-items:center;border-radius:50%;background:color-mix(in srgb,currentColor 10%,transparent);width:2.8rem;height:2.8rem;flex-shrink:0}
:where(.ops-noc) .emblem .ico{width:1.58rem;height:1.58rem}
:where(.ops-noc) .headline b{font-size:1.23rem;line-height:1.18;font-weight:680}
:where(.ops-noc) .headline small{margin-top:.14rem;line-height:1.3;color:#c2cbd4;font-size:.83rem}
:where(.ops-noc) .tools{gap:.5rem}
:where(.ops-noc) .sampleSelect{position:relative}
:where(.ops-noc) .pick,:where(.ops-noc) .light,:where(.ops-noc) .tbtn,:where(.ops-noc) .quiet,:where(.ops-noc) .close{border:1px solid #343d45;background:#1c2228;border-radius:.46rem}
:where(.ops-noc) .pick{padding:.3rem .72rem;gap:.75rem;min-height:3.12rem}
:where(.ops-noc) .pick small{font-size:.7rem;line-height:1.25}
:where(.ops-noc) .pick strong{font-size:.9rem;font-weight:620}
:where(.ops-noc) .pick>span:nth-child(2){min-width:7.72rem;line-height:1.25}
:where(.ops-noc) #choiceIcon{color:#c2d4e1}
:where(.ops-noc) #selectArrow .ico{width:.95rem;color:var(--muted)}
:where(.ops-noc) .tbtn,:where(.ops-noc) .close{height:2.42rem;width:2.42rem;justify-content:center;color:#d2dbe2}
:where(.ops-noc) .tbtn .ico{width:1.25rem;height:1.25rem}
:where(.ops-noc) .pick:hover,:where(.ops-noc) .light:hover,:where(.ops-noc) .tbtn:hover,:where(.ops-noc) .quiet:hover,:where(.ops-noc) .close:hover,:where(.ops-noc) .pick[aria-expanded=true]{border-color:#55616d;background-color:#29323c}
:where(.ops-noc) .clock{text-align:right;min-width:8.7rem;display:grid;gap:.16rem;line-height:1.15;margin:0 .5rem 0 .12rem}
:where(.ops-noc) .clock b{font-size:1.39rem;letter-spacing:-.015em;font-weight:625}
:where(.ops-noc) .clock b small{font-size:.68rem;margin-left:.36rem;display:inline}
:where(.ops-noc) #fresh{font-size:.76rem;display:flex;align-items:center;justify-content:flex-end;gap:.4rem}
:where(.ops-noc) .dot{width:.44rem;height:.44rem;border-radius:50%;background:currentColor;display:inline-block;flex:none}
:where(.ops-noc) .choices{padding:.37rem;position:absolute;right:0;top:calc(100% + .47rem);background:#1a2026;z-index:5;border-radius:.72rem;box-shadow:0 1.5rem 4rem #000b;border:1px solid #3d4750;width:22rem}
:where(.ops-noc) .choices button{border-radius:.4rem;padding:.76rem .7rem;gap:.75rem;width:100%;font-size:.95rem}
:where(.ops-noc) .choices button[aria-pressed=true]{background:#29333e}
:where(.ops-noc) .choices button:hover{background-color:#323c46}
:where(.ops-noc) .choices button small{margin-top:.18rem}
:where(.ops-noc) .choices button>span:nth-child(2){flex:1}
:where(.ops-noc) .choices button:last-child{border-top:1px solid var(--line);margin-top:.28rem}
:where(.ops-noc) .choices .eyebrow{padding:.52rem .7rem}
:where(.ops-noc) kbd{font:inherit;font-size:.75rem;color:var(--muted);padding:.09rem .33rem;border:1px solid #414950;border-radius:.28rem}
:where(.ops-noc) .body{display:grid;grid-template-rows:7.1rem minmax(0,1fr) 4.2rem;gap:.8rem;padding:.94rem 1.15rem .87rem}
:where(.ops-noc) .metrics,:where(.ops-noc) .panel,:where(.ops-noc) footer{background:var(--surface);border:1px solid var(--line);border-radius:.72rem;overflow:hidden}
:where(.ops-noc) .metrics{display:grid;grid-template-columns:1fr 1fr 1fr 1fr 1.055fr;background:linear-gradient(120deg,#191e23,#14181c)}
:where(.ops-noc) .metric,:where(.ops-noc) .flag{position:relative}
:where(.ops-noc) .metric{padding:.62rem 1.15rem;display:flex;flex-direction:column;justify-content:center;gap:.09rem}
:where(.ops-noc) .metric+.metric:before,:where(.ops-noc) .flag+.flag:before{position:absolute;content:"";width:1px;top:17%;bottom:17%;left:0;background:#32393f}
:where(.ops-noc) .mlab{color:#c4cfd8;gap:.5rem;font-size:.94rem;font-weight:565}
:where(.ops-noc) .mlab .ico{color:#96a7b6;width:1.02rem;height:1.02rem}
:where(.ops-noc) .stat{width:100%;gap:.33rem;line-height:1.22;white-space:nowrap}
:where(.ops-noc) .stat b{font-size:2.28rem;font-weight:640;letter-spacing:-.055em}
:where(.ops-noc) .unit{font-size:1.03rem;color:#bbc6d0;align-self:flex-end;margin-bottom:.38rem}
:where(.ops-noc) .spark{width:100%;height:100%}
:where(.ops-noc) .stat .spark{margin-left:auto;width:43%;height:2.43rem}
:where(.ops-noc) .stat>.ico{margin-left:auto;width:1.85rem;height:1.85rem;color:var(--grey)}
:where(.ops-noc) .cpumini{display:flex;flex-direction:column;font-size:.72rem;color:var(--muted);margin-left:auto;text-align:right;line-height:1.3}
:where(.ops-noc) .cpumini strong{font-weight:590;color:#d7e2ee;font-size:1rem}
:where(.ops-noc) .metric small{font-size:.82rem}
:where(.ops-noc) .matrix{display:grid;grid-template-columns:minmax(0,34fr) minmax(0,38fr) minmax(0,28fr);grid-template-rows:repeat(2,minmax(0,1fr));gap:.8rem}
:where(.ops-noc) .panel{display:flex;flex-direction:column;min-width:0;position:relative}
:where(.ops-noc) .panelhead{padding:0 1rem;min-height:3.18rem;gap:.77rem;flex:none}
:where(.ops-noc) h2{gap:.57rem;font-size:1.13rem}
:where(.ops-noc) h2 .ico{color:#a8bbc9;width:1.16rem;height:1.16rem}
:where(.ops-noc) .panelhead small{font-size:.79rem;color:#a5b2be}
:where(.ops-noc) .light{font-size:.77rem;line-height:1;padding:.46rem .64rem;white-space:nowrap;font-weight:590;margin-left:auto;color:#d6dfe6;border-radius:.42rem}
:where(.ops-noc) .cols,:where(.ops-noc) .tbl{display:grid;align-items:center;text-align:right;gap:.48rem;padding:0 1.03rem}
:where(.ops-noc) .cols{background:#ffffff03;border-top:1px solid var(--line2);height:1.89rem;flex:none;font-size:.77rem;color:#a5b2be}
:where(.ops-noc) .cols>span:first-child{text-align:left}
:where(.ops-noc) .wcols{grid-template-columns:minmax(0,1fr) 4rem 3.65rem 5.03rem 5.35rem}
:where(.ops-noc) .last-ok{grid-column:2/5;color:var(--muted);font-size:.8rem;white-space:nowrap}
:where(.ops-noc) .route-peaks :is(td,th){padding:.58rem .26rem;white-space:nowrap}
:where(.ops-noc) .route-peaks td:first-child{overflow-wrap:anywhere;white-space:normal}
:where(.ops-noc) .pcols{grid-template-columns:minmax(0,1fr) 3.6rem 4.02rem 5.5rem 6.85rem}
:where(.ops-noc) .pcols>:last-child{justify-self:start;margin-left:1.3rem}
:where(.ops-noc) .rows{display:grid;grid-template-rows:repeat(6,minmax(0,1fr));flex:1;min-height:0}
:where(.ops-noc) .tbl{border-top:1px solid var(--line2);font-size:.92rem;color:#d5dde6;font-weight:520}
:where(.ops-noc) .tbl b{font-weight:590}
:where(.ops-noc) .name{gap:.61rem;color:#eaf0f4;font-weight:590;font-size:.94rem;white-space:nowrap}
:where(.ops-noc) .name .ico{color:#a8b8c6;width:1rem;height:1rem}
:where(.ops-noc) .tbl .spark{height:1.14rem}
:where(.ops-noc) .tint{background:linear-gradient(90deg,color-mix(in srgb,currentColor 9%,transparent),color-mix(in srgb,currentColor 2%,transparent));box-shadow:inset .17rem 0 0 currentColor}
:where(.ops-noc) .tint.red{color:var(--red)}:where(.ops-noc) .tint.amber{color:var(--amber)}
:where(.ops-noc) .tbl.tint>span:nth-child(2){color:#e0e7eb}
:where(.ops-noc) .tbl.tint:hover,:where(.ops-noc) .tbl:hover{background-color:#ffffff0a}
:where(.ops-noc) .tag{font-size:.83rem;gap:.45rem;white-space:nowrap;font-weight:570}
:where(.ops-noc) .tag .dot{width:.39rem;height:.39rem}
:where(.ops-noc) .topo{position:relative;background-image:radial-gradient(#34404a9c .7px,transparent .9px);background-size:.84rem .84rem;flex:1;margin:0 1rem}
:where(.ops-noc) .topo>svg{position:absolute;width:100%;height:100%;inset:0;overflow:visible}
:where(.ops-noc) .node{position:absolute;transform:translateY(-50%);border-radius:.51rem;border:1px solid #39434a;padding:.48rem .61rem;gap:.49rem;background:#1c2329;line-height:1.16}
:where(.ops-noc) .node:hover{border-color:#687b8c;background-color:#252e36}
:where(.ops-noc) .node b{color:#e8edf2;font-size:.865rem;font-weight:620;display:block}
:where(.ops-noc) .node small{font-size:.74rem;margin-top:.19rem}
:where(.ops-noc) .node .ico{width:1.12rem;height:1.12rem}
:where(.ops-noc) .node .dot{margin-left:auto}
:where(.ops-noc) .lane0{left:0;width:22%;min-height:19.8%;padding-block:.28rem}
:where(.ops-noc) .lane0 small{color:currentColor;line-height:1.12;margin-top:.12rem}
:where(.ops-noc) .source-history{height:4.8rem;margin:.5rem 0}
:where(.ops-noc) .lane1{left:36.5%;width:22%;flex-direction:column;justify-content:center;text-align:center;min-height:47%;background:color-mix(in srgb,currentColor 8%,var(--surface));border:1px solid color-mix(in srgb,currentColor 60%,var(--line));padding:.6rem .06rem;gap:.5rem}
:where(.ops-noc) .lane1:hover{background:color-mix(in srgb,currentColor 17%,var(--surface))}
:where(.ops-noc) .lane1 .ico{height:1.56rem;width:1.56rem}
:where(.ops-noc) .lane1 b{font-size:.96rem}
:where(.ops-noc) .lane2{left:73%;width:27%;height:22%}
:where(.ops-noc) .lane2.amber{border-color:#7e6338;background:#29251e}
:where(.ops-noc) .lane2.amber small{color:var(--amber)}
:where(.ops-noc) .key{margin:.65rem 1rem .8rem;gap:1rem;font-size:.76rem;color:var(--muted)}
:where(.ops-noc) .key span{gap:.4rem}
:where(.ops-noc) .key span:last-child{margin-left:auto}
:where(.ops-noc) .key i{width:1.35rem;border-top:.12rem solid var(--green)}
:where(.ops-noc) .key i.dash{border-top:.12rem dashed var(--grey)}
:where(.ops-noc) .inc .panelhead small{margin-left:auto}
:where(.ops-noc) .casebody{display:flex;flex:1;flex-direction:column;padding:.06rem .98rem .95rem;gap:.85rem}
:where(.ops-noc) .case,:where(.ops-noc) .clearcase{display:flex;flex-direction:column;justify-content:center;flex:1}
:where(.ops-noc) .case{background:linear-gradient(100deg,color-mix(in srgb,currentColor 8%,transparent),color-mix(in srgb,currentColor 3%,transparent));border:1px solid color-mix(in srgb,currentColor 35%,var(--line));border-radius:.57rem;padding:.8rem .97rem;gap:.48rem}
:where(.ops-noc) .casetop{gap:.52rem;font-size:.84rem}
:where(.ops-noc) .casetop strong{letter-spacing:-.01em;font-weight:590}
:where(.ops-noc) .casetop>span:last-child{margin-left:auto;color:#b6bfc8;font-size:.79rem}
:where(.ops-noc) .severity{border-radius:.28rem;background:color-mix(in srgb,currentColor 15%,transparent);padding:.15rem .43rem;font-weight:745;font-size:.83rem}
:where(.ops-noc) .ititle{font-size:1.25rem;color:var(--white);margin-top:.09rem}
:where(.ops-noc) .icopy{font-size:.91rem;color:#c9d1d9;line-height:1.44}
:where(.ops-noc) .follow{padding-top:.58rem;margin-top:.15rem;border-top:1px solid #ffffff1a;gap:.48rem;font-size:.865rem;color:#ebeff5}
:where(.ops-noc) .follow .ico{width:1rem;height:1rem;color:var(--muted)}
:where(.ops-noc) .clearcase{text-align:center;align-items:center;gap:.58rem}
:where(.ops-noc) .stand{width:3.3rem;height:3.3rem}
:where(.ops-noc) .stand .ico{width:2rem;height:2rem}
:where(.ops-noc) .clearcase b{font-size:1.27rem}
:where(.ops-noc) .clearcase p{font-size:.9rem;max-width:22rem;color:#bec8d1;line-height:1.5}
:where(.ops-noc) .btnrow{gap:.54rem}
:where(.ops-noc) .primary{justify-content:center;flex:1;min-height:2.63rem;gap:.52rem;background:#e6ebef;color:#121518;font-weight:660;font-size:.91rem;text-align:center;border-radius:.48rem;padding:.47rem .74rem}
:where(.ops-noc) .primary:hover{background:#fff}
:where(.ops-noc) .primary .ico{width:1.05rem;height:1.05rem}
:where(.ops-noc) .primary.quiet{background:#21272e;color:#f3f6f8;border-color:#39434a}
:where(.ops-noc) .primary.quiet:hover{background:#2d353e}
:where(.ops-noc) .casebody>.primary{flex:0 0 2.63rem}
:where(.ops-noc) .stat b,:where(.ops-noc) .arc b,:where(.ops-noc) .readouts b,:where(.ops-noc) .tbl b,:where(.ops-noc) .jump small,:where(.ops-noc) .node small{font-variant-numeric:proportional-nums}
:where(.ops-noc) .charts{position:relative;padding:.02rem 1.05rem .78rem;flex:1;display:grid;grid-template-rows:1.4rem 1fr 1.56rem 1fr 1.19rem;min-height:0;gap:.14rem}
:where(.ops-noc) .subtitle{font-size:.865rem;gap:.47rem;color:#d6e0e9;font-weight:580}
:where(.ops-noc) .subtitle>span:last-child{margin-left:auto;color:var(--muted);font-size:.78rem;font-weight:500}
:where(.ops-noc) .subtitle>span b{color:#d4dee7}
:where(.ops-noc) .subtitle .limit:before{content:"";display:inline-block;width:1rem;border-top:1px dashed var(--amber);margin:0 .48rem .2rem 0}
:where(.ops-noc) .plot{display:grid;grid-template-columns:2.8rem minmax(0,1fr);min-height:0}
:where(.ops-noc) .plot svg{width:100%;height:100%;min-height:0}
:where(.ops-noc) .ylabels{position:relative}
:where(.ops-noc) .ylabels b{position:absolute;right:.68rem;transform:translateY(-50%);font-size:.73rem;color:var(--grey);font-weight:490}
:where(.ops-noc) .ylabels b:first-child{top:8%}
:where(.ops-noc) .ylabels b:nth-child(2){top:50%}
:where(.ops-noc) .plot:nth-child(4) .ylabels b:nth-child(2){top:36%}
:where(.ops-noc) .ylabels b:last-child{top:92%}
:where(.ops-noc) .axis{display:flex;justify-content:space-between;padding-left:2.8rem;font-size:.75rem;color:var(--muted);align-self:end}
:where(.ops-noc) #hoverline{position:absolute;top:1.75rem;height:calc(100% - 4.35rem);border-left:1px dotted #e7f5ffb3;pointer-events:none}
:where(.ops-noc) .tooltip{position:absolute;top:28%;background:#222a33;box-shadow:0 .3rem 1.25rem #0007;border:1px solid #475463;border-radius:.5rem;padding:.68rem .87rem;color:var(--white);line-height:1.55;pointer-events:none;font-size:.82rem}
:where(.ops-noc) .dbbody{display:flex;flex:1;min-height:0;flex-direction:column;padding:0 1rem .2rem;justify-content:space-evenly;gap:.45rem}
:where(.ops-noc) .gauges,:where(.ops-noc) .dbmini{width:100%;display:grid;text-align:center}
:where(.ops-noc) .gauges{grid-template-columns:1fr 1fr;min-height:0;align-items:center}
:where(.ops-noc) .arc{position:relative;max-width:12.2rem;margin:auto;width:100%}
:where(.ops-noc) .arc svg{width:100%}
:where(.ops-noc) .arc b{color:var(--white);position:absolute;top:70%;left:50%;transform:translate(-50%,-50%);font-size:1.65rem;letter-spacing:-.05em}
:where(.ops-noc) .arc b small{display:inline;font-size:1rem;color:#ccd6e0;font-weight:620}
:where(.ops-noc) .gauge strong{color:#e5ecf2;font-size:1rem}
:where(.ops-noc) .gauge>small{font-size:.84rem;margin-top:.16rem}
:where(.ops-noc) .dbmini{grid-template-columns:repeat(3,1fr);border-top:1px solid var(--line);padding:1.03rem 0 .3rem}
:where(.ops-noc) .dbmini>span+span{border-left:1px solid #303940}
:where(.ops-noc) .dbmini b{display:block;font-size:1.05rem;margin-top:.22rem}
:where(.ops-noc) footer{display:grid;grid-template-columns:1.1fr 1fr 1fr 1fr 1fr 1fr 1fr}
:where(.ops-noc) .flag{gap:.7rem;justify-content:flex-start;padding-left:1.4rem}
:where(.ops-noc) .flag span{min-width:0}
:where(.ops-noc) .flag b{display:block;margin-top:.1rem;font-weight:610;font-size:.94rem;letter-spacing:-.015em}
:where(.ops-noc) .flag .ico{width:1.24rem;height:1.24rem}
:where(.ops-noc) .flag.grey b{color:#cad3db}
:where(.ops-noc) .app.scene-stale :is(.metrics,.matrix,footer){filter:saturate(.06);opacity:.81}
:where(.ops-noc) .held .topo circle{display:none}
@media(prefers-reduced-motion:reduce){:where(.ops-noc) .topo circle{display:none}:where(.ops-noc) *{transition:none!important}}
:where(.ops-noc) dialog{inset:0 0 0 auto;position:fixed;width:min(39rem,100vw);height:100dvh;max-height:none;max-width:none;margin:0;background:#13181d;border:0;border-left:1px solid #39424b;padding:0;color:var(--white);box-shadow:-1.4rem 0 4rem #0005;overflow:auto;scrollbar-width:thin;scrollbar-color:#485460 transparent;overscroll-behavior:contain}
:where(.ops-noc) dialog::backdrop{background:#05080c87}
@media(prefers-reduced-motion:no-preference){:where(.ops-noc) dialog[open]{animation:noc-slide .18s ease-out both}@keyframes noc-slide{from{opacity:.35;transform:translateX(1.5rem)}to{opacity:1;transform:translateX(0)}}}
:where(.ops-noc) .insHead{height:4.1rem;padding:0 1.52rem;position:sticky;top:0;background:#13181df5;border-bottom:1px solid var(--line);z-index:2;justify-content:space-between}
:where(.ops-noc) .eyebrow{text-transform:uppercase;font-weight:680;letter-spacing:.1em;font-size:.75rem;color:#9caebd}
:where(.ops-noc) .back{display:flex;align-items:center;padding:.5rem .6rem .5rem .13rem;gap:.4rem;color:#d2dfe8;font-size:.93rem;border-radius:.45rem}
:where(.ops-noc) .inside{padding:1.65rem 1.55rem 2rem;display:flex;flex-direction:column;gap:1.28rem}
:where(.ops-noc) .dtitle{display:flex;align-items:center;gap:.88rem}
:where(.ops-noc) .dsymbol{width:3.26rem;height:3.26rem;border-radius:.8rem}
:where(.ops-noc) .dsymbol .ico{width:1.6rem;height:1.6rem}
:where(.ops-noc) .dlabel{font-size:.86rem;font-weight:610}
:where(.ops-noc) .dtitle h1{font-size:1.67rem;letter-spacing:-.045em;margin:.13rem 0 0;line-height:1.17}
:where(.ops-noc) .context{font-size:.82rem;margin-top:-.4rem}
:where(.ops-noc) .inside p{color:#c4cfd9;line-height:1.56;font-size:.97rem;font-weight:470;letter-spacing:-.006em}
:where(.ops-noc) .inside .lede{font-size:1.03rem;color:#e2e7ed;line-height:1.54}
:where(.ops-noc) .links,:where(.ops-noc) .readouts{border:1px solid #2f383f;border-radius:.68rem;overflow:hidden;background:#191f25}
:where(.ops-noc) .jump{width:100%;gap:.8rem;padding:.87rem 1rem}
:where(.ops-noc) .jump:hover{background:#222a33}
:where(.ops-noc) .jump+.jump{border-top:1px solid var(--line)}
:where(.ops-noc) .jump .ico{width:1.22rem;height:1.22rem}
:where(.ops-noc) .jump>span:nth-child(2){flex:1}
:where(.ops-noc) .jump b{font-size:.99rem;font-weight:610}
:where(.ops-noc) .jump>.ico{transform:rotate(180deg);color:var(--grey);width:.97rem;height:.97rem}
:where(.ops-noc) .jump small,:where(.ops-noc) .step small{margin-top:.2rem;font-size:.85rem}
:where(.ops-noc) .ops-steps{background:#191f25;border:1px solid #2f383f;border-radius:.68rem;padding:.1rem .95rem;overflow-wrap:anywhere}
:where(.ops-noc) .ops-steps p{padding:.75rem 0}
:where(.ops-noc) .ops-steps p+p{border-top:1px solid #2f383f}
:where(.ops-noc) .ops-steps b{color:#e9edf0;display:block;margin-bottom:.16rem}
:where(.ops-noc) .ops-steps p:last-child b{color:var(--blue)}
:where(.ops-noc) .readouts{display:grid;grid-template-columns:repeat(3,1fr);gap:1px;background:#30383e}
:where(.ops-noc) .readouts>div{background:#191f25;padding:.9rem .4rem .9rem .91rem}
:where(.ops-noc) .readouts b{display:block;font-size:1.3rem;font-weight:630;margin-top:.24rem;letter-spacing:-.047em}
:where(.ops-noc) .readouts small{font-size:.78rem}
:where(.ops-noc) .part{display:flex;flex-direction:column;gap:.76rem}
:where(.ops-noc) h3{font-size:1.1rem;letter-spacing:-.02em}
:where(.ops-noc) .note{display:flex;gap:.8rem;align-items:flex-start;background:color-mix(in srgb,currentColor 6%,#13181d);border:1px solid color-mix(in srgb,currentColor 22%,var(--line));border-radius:.58rem;padding:.83rem 1rem}
:where(.ops-noc) .note .ico{margin-top:.13rem}
:where(.ops-noc) .note p{font-size:.914rem;color:#d6e0e9;overflow-wrap:anywhere}
:where(.ops-noc) .steps{position:relative}
:where(.ops-noc) .steps:before{content:"";position:absolute;left:.38rem;width:1px;top:.74rem;height:calc(100% - 2.4rem);background:#36434d}
:where(.ops-noc) .step{position:relative;align-items:flex-start;gap:.78rem;padding:.14rem 0 .98rem}
:where(.ops-noc) .step:last-child{padding-bottom:0}
:where(.ops-noc) .step .dot{margin:.43rem .14rem 0 .18rem;box-shadow:0 0 0 .26rem var(--surface)}
:where(.ops-noc) .step b{font-size:.96rem;font-weight:590}
:where(.ops-noc) .step time{margin-left:auto;font-size:.83rem;color:#a5b2be}
:where(.ops-noc) .step small{line-height:1.45}
:where(.ops-noc) .actionbar{gap:.7rem;align-items:stretch}
:where(.ops-noc) .actionbar button{min-height:2.97rem}
:where(.ops-noc) .volbars{height:4.4rem;display:flex;gap:2%;border-bottom:1px solid var(--line);align-items:flex-end}
:where(.ops-noc) .volbars div{flex:1;background:currentColor;border-radius:.17rem .17rem 0 0;opacity:.85}
:where(.ops-noc) .spread{display:flex;justify-content:space-between;gap:.2rem;align-items:center;color:#bdc9d4;font-size:.88rem}
:where(.ops-noc) code{padding:.74rem .85rem;border-radius:.39rem;background:#0c1014;color:#bfdbed;font:500 .83rem/1.45 ui-monospace,monospace;white-space:normal;overflow-wrap:anywhere}
:where(.ops-noc) form{display:flex;flex-direction:column;gap:.75rem}
:where(.ops-noc) form label{font-weight:640}
:where(.ops-noc) form .actionbar{margin-top:.4rem}
:where(.ops-noc) textarea,:where(.ops-noc) .search{background:#0d1217;outline:none;border:1px solid #37434e;padding:.75rem .93rem;border-radius:.54rem;width:100%;display:flex;gap:.6rem}
:where(.ops-noc) textarea{resize:vertical;line-height:1.58}
:where(.ops-noc) .search input{border:0;background:transparent;outline:none;width:100%}
:where(.ops-noc) .search:focus-within{border-color:var(--blue)}
:where(.ops-noc) .search .ico{color:var(--muted)}
:where(.ops-noc) .filters{display:flex;gap:.53rem;margin-top:-.42rem}
:where(.ops-noc) .filters button{padding:.48rem .78rem;font-size:.88rem;border:1px solid #36414a;background:#1f262e;border-radius:.43rem;color:#bfced9}
:where(.ops-noc) .filters button[aria-pressed=true]{background:#1d3550;border-color:#4374a3;color:#c1e0ff}
:where(.ops-noc) .filters button:hover{border-color:#7b95ab}
:where(.ops-noc) table{width:100%;color:var(--white);border-collapse:collapse;font-size:.91rem}
:where(.ops-noc) th{font-weight:570;color:var(--muted)}
:where(.ops-noc) th,:where(.ops-noc) td{padding:.55rem;text-align:right;border-bottom:1px solid var(--line)}
:where(.ops-noc) th:first-child,:where(.ops-noc) td:first-child{text-align:left}
:where(.ops-noc) .hbar{background:#37434e;height:.56rem;overflow:hidden;border-radius:.4rem}
:where(.ops-noc) .hbar i{display:block;background:var(--blue);width:26%;height:100%}
:where(.ops-noc) #toast{position:fixed;left:50%;transform:translateX(-50%);bottom:2rem;font-size:.9rem;z-index:30;color:#fff;background:#27303a;box-shadow:0 .56rem 1.7rem #000b;max-width:90vw;border:1px solid #48535d;border-radius:.55rem;padding:.87rem 1.35rem}



@media(min-width:1151px) and (max-height:719px){
 .ops-noc{--u:clamp(10px,1.666667vh,12px)}
}
@media(min-width:1151px) and (min-aspect-ratio:5/4) and (max-aspect-ratio:3/2){
 :where(.ops-noc) .panelhead{min-height:3.82rem}:where(.ops-noc) .cols{height:2.36rem}:where(.ops-noc) .app{grid-template-rows:5.35rem minmax(0,1fr)}:where(.ops-noc) .body{grid-template-rows:8rem minmax(0,1fr) 4.78rem}:where(.ops-noc) .arc{max-width:13.56rem}:where(.ops-noc) .lane1{gap:.8rem}:where(.ops-noc) .case{gap:.89rem}:where(.ops-noc) .casebody{padding:0 1rem 1.24rem}:where(.ops-noc) .node{gap:.78rem}
}
@media(max-width:1279px){
 :where(.ops-noc) .lane0,:where(.ops-noc) .lane2{padding:.32rem .39rem;gap:.4rem}
 :where(.ops-noc) .lane1 b{font-size:.88rem}:where(.ops-noc) .lane1 small{font-size:.71rem}
 :where(.ops-noc) .tbl,:where(.ops-noc) .cols{gap:.36rem;padding:0 .86rem}
 :where(.ops-noc) .wcols{grid-template-columns:minmax(0,1fr) 3.8rem 3.2rem 4.55rem 4.8rem}
 :where(.ops-noc) .pcols{grid-template-columns:minmax(0,1fr) 3.4rem 3.5rem 5rem 6.35rem}
 :where(.ops-noc) .pcols>:last-child{margin-left:1rem}
 :where(.ops-noc) .flag{padding-left:1rem}
 :where(.ops-noc) .case{padding:.78rem .83rem}
}
@media(max-width:1150px),(max-aspect-ratio:5/4){
 .ops-noc{--u:clamp(12px,1.24vw,19px)} :where(.ops-noc) .app{height:auto;min-height:100dvh;display:block}
 :where(.ops-noc) .body{padding:.88rem;grid-template-rows:auto auto auto}
 :where(.ops-noc) .matrix{grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:repeat(3,22.4rem);grid-template-areas:"wf inc" "mp tf" "sv db"}
 :where(.ops-noc) .wf{grid-area:wf}:where(.ops-noc) .inc{grid-area:inc}:where(.ops-noc) .mp{grid-area:mp}:where(.ops-noc) .tf{grid-area:tf}:where(.ops-noc) .sv{grid-area:sv}:where(.ops-noc) .db{grid-area:db}
 :where(.ops-noc) header{padding:.83rem 1rem;gap:.5rem;display:grid;grid-template-columns:1fr auto;grid-template-areas:"id tl" "hl hl"}
 :where(.ops-noc) .headline{grid-area:hl;justify-content:center;background:#191e24;padding:.52rem 1rem;gap:.74rem;display:flex}
 :where(.ops-noc) .headline>span:last-child{display:flex;align-items:center;gap:.88rem}
 :where(.ops-noc) .headline b{font-size:1.11rem}
 :where(.ops-noc) .headline small{margin:0}
 :where(.ops-noc) .emblem{width:2.15rem;height:2.15rem}:where(.ops-noc) .emblem .ico{width:1.24rem;height:1.24rem}
 :where(.ops-noc) .tools{grid-area:tl}:where(.ops-noc) .logo{width:8.6rem}
 :where(.ops-noc) .metric{padding:.85rem .8rem}
 :where(.ops-noc) .stat b{font-size:2rem}:where(.ops-noc) .mlab{font-size:.88rem;gap:.36rem}
 :where(.ops-noc) .stat .spark{width:34%;height:2rem}
 :where(.ops-noc) .cpumini{font-size:.69rem}:where(.ops-noc) .cpumini strong{font-size:.85rem}
 :where(.ops-noc) .metric small{font-size:.78rem}
 :where(.ops-noc) footer{grid-template-columns:repeat(4,1fr)}
 :where(.ops-noc) .flag{padding:.76rem 1rem}:where(.ops-noc) .flag:nth-child(5):before{display:none}
 :where(.ops-noc) .flag:nth-child(n+5){border-top:1px solid var(--line)}
 :where(.ops-noc) .case{gap:.62rem}
 :where(.ops-noc) .icopy{max-width:32rem}
 :where(.ops-noc) .arc{max-width:13.5rem}
}
@media(min-width:741px) and (max-width:920px){
 :where(.ops-noc) .metrics{grid-template-columns:repeat(5,minmax(0,1fr))}
 :where(.ops-noc) .stat .spark,:where(.ops-noc) .cpumini,:where(.ops-noc) .node .dot{display:none}
 :where(.ops-noc) .metric{padding:.69rem}
 :where(.ops-noc) .mlab{font-size:.82rem}:where(.ops-noc) .metric small{font-size:.67rem}
 :where(.ops-noc) .pcols{grid-template-columns:minmax(0,1fr) 2.5rem 2.9rem 4.4rem 5.2rem}
 :where(.ops-noc) .pcols>:last-child{margin-left:.4rem}
 :where(.ops-noc) .tbl,:where(.ops-noc) .cols{padding:0 .7rem;gap:.24rem}
 :where(.ops-noc) .tbl,:where(.ops-noc) .name{font-size:.82rem}
 :where(.ops-noc) .wcols{grid-template-columns:minmax(0,1fr) 3.15rem 2.98rem 4.1rem 3.85rem}
 :where(.ops-noc) .pcols .name .ico{display:none}
 :where(.ops-noc) .lane0,:where(.ops-noc) .lane2{padding:.3rem}:where(.ops-noc) .node b{font-size:.78rem}:where(.ops-noc) .node small{font-size:.68rem}:where(.ops-noc) .lane0{width:23%}
 :where(.ops-noc) .node .ico{width:.94rem}:where(.ops-noc) .lane1 b{font-size:.81rem}:where(.ops-noc) .lane1 .ico{width:1.4rem}
 :where(.ops-noc) .key{font-size:.685rem}:where(.ops-noc) .key i{width:1rem}:where(.ops-noc) .tag{font-size:.73rem}
}
@media(max-width:740px){
 .ops-noc{--u:clamp(13px,3.6vw,16px)}
 :where(.ops-noc) header{padding:.89rem .86rem .74rem;row-gap:.85rem;column-gap:.3rem}
 :where(.ops-noc) .body{padding:.78rem;gap:.78rem}
 :where(.ops-noc) .identity{gap:.6rem}:where(.ops-noc) .logo{width:7.06rem}:where(.ops-noc) .seam{height:1.71rem}:where(.ops-noc) .noc b{font-size:1.05rem}:where(.ops-noc) .noc .muted{font-size:.62rem}
 :where(.ops-noc) .tools{gap:.38rem}
 :where(.ops-noc) .tbtn{width:max(34px,2.3rem);height:max(34px,2.3rem)}
 :where(.ops-noc) .clock,:where(.ops-noc) #full,:where(.ops-noc) #choiceIcon{display:none}
 :where(.ops-noc) .pick{min-height:2.45rem;gap:.22rem;padding:.25rem .45rem}
 :where(.ops-noc) .pick small{font-size:.65rem}:where(.ops-noc) .pick strong{font-size:.76rem}
 :where(.ops-noc) .pick>span:nth-child(2){min-width:0}:where(.ops-noc) .pick #selectArrow .ico{width:.77rem}
 :where(.ops-noc) .sampleSelect{position:static}:where(.ops-noc) .choices{right:.75rem;top:3.97rem;max-width:calc(100vw - 1.5rem)}
 :where(.ops-noc) .headline{padding:.72rem .76rem;justify-content:flex-start}
 :where(.ops-noc) .headline>span:last-child{display:block}
 :where(.ops-noc) .headline b{font-size:1.05rem}
 :where(.ops-noc) .headline small{font-size:.8rem;margin-top:.15rem}
 :where(.ops-noc) .headline .emblem{width:2.38rem;height:2.38rem}
 :where(.ops-noc) .metrics{grid-template-columns:1fr 1fr}
 :where(.ops-noc) .metric{padding:.72rem .78rem;gap:.12rem;min-width:0}
 :where(.ops-noc) .metric:nth-child(n+3){border-top:1px solid var(--line)}
 :where(.ops-noc) .metric:nth-child(odd):before{display:none}
 :where(.ops-noc) .metric:last-child{grid-column:1/-1;display:grid;align-items:center;grid-template-columns:1fr 1fr}
 :where(.ops-noc) .metric:last-child .stat{grid-area:1/2/3/3}
 :where(.ops-noc) .metric:last-child .stat b{font-size:1.6rem}
 :where(.ops-noc) .mlab{font-size:.8rem}
 :where(.ops-noc) .metric small{font-size:.715rem}
 :where(.ops-noc) .stat{gap:.21rem}:where(.ops-noc) .stat b{font-size:1.86rem}:where(.ops-noc) .stat .unit{font-size:.84rem;margin-bottom:.29rem}
 :where(.ops-noc) .stat .spark{width:32%;height:1.83rem}
 :where(.ops-noc) .cpumini strong{font-size:.84rem}
 :where(.ops-noc) .matrix{display:flex;flex-direction:column;gap:.78rem}
 :where(.ops-noc) .panel{flex:none;height:24.9rem}
 :where(.ops-noc) .inc{order:-1;height:auto;min-height:17rem}
 :where(.ops-noc) .casebody{gap:.65rem;padding:.12rem .78rem .8rem}
 :where(.ops-noc) .clearcase{padding:.2rem 0 .55rem;gap:.42rem}
 :where(.ops-noc) .case{padding:.76rem .82rem;gap:.28rem}:where(.ops-noc) .case .ititle{font-size:1.14rem}
 :where(.ops-noc) .primary,:where(.ops-noc) .primary.quiet{min-height:2.95rem}
 :where(.ops-noc) .panelhead{padding:0 .82rem;min-height:3.53rem;gap:.62rem}
 :where(.ops-noc) .panelhead h2{font-size:1.03rem;gap:.43rem}
 :where(.ops-noc) .panelhead small{font-size:.75rem}
 :where(.ops-noc) .light{font-size:.78rem;padding:.57rem .66rem}
 :where(.ops-noc) .mp{height:23.6rem}:where(.ops-noc) .tf{height:21.8rem}:where(.ops-noc) .db{height:20rem}
 :where(.ops-noc) .topo{margin:.02rem .72rem}:where(.ops-noc) .node b{font-size:.8rem}:where(.ops-noc) .lane0{width:24%;justify-content:center;padding:0}:where(.ops-noc) .lane0 .ico{display:none}
 :where(.ops-noc) .lane1{width:26%;left:34.5%}:where(.ops-noc) .lane1 b{font-size:.82rem}:where(.ops-noc) .lane1 small{font-size:.68rem}
 :where(.ops-noc) .lane2{width:30%;left:70%;padding:.26rem .23rem;gap:.38rem;justify-content:center}:where(.ops-noc) .lane2 .dot{display:none}
 :where(.ops-noc) .lane2 .ico{width:.92rem}:where(.ops-noc) .node small{font-size:.68rem}
 :where(.ops-noc) .key{font-size:.67rem;gap:.72rem;margin:.71rem .76rem .8rem}:where(.ops-noc) .key i{width:.9rem}
 :where(.ops-noc) .cols,:where(.ops-noc) .tbl{padding:0 .76rem;gap:.22rem}
 :where(.ops-noc) .cols{font-size:.72rem;height:2.01rem}
 :where(.ops-noc) .tbl,:where(.ops-noc) .name{font-size:.867rem}
 :where(.ops-noc) .wcols{grid-template-columns:minmax(0,1fr) 3.85rem 3.38rem 4.43rem}:where(.ops-noc) .wcols>:last-child{display:none}
 :where(.ops-noc) .pcols{grid-template-columns:minmax(0,1fr) 2.55rem 2.84rem 4.23rem 4.95rem}:where(.ops-noc) .pcols>:last-child{margin-left:.53rem}
 :where(.ops-noc) .pcols .name .ico{display:none}:where(.ops-noc) .tag{font-size:.74rem;gap:.34rem}
 :where(.ops-noc) .arc{max-width:11.36rem}
 :where(.ops-noc) footer{grid-template-columns:1fr 1fr}
 :where(.ops-noc) .flag{padding:.75rem .88rem}:where(.ops-noc) .flag:nth-child(odd):before{display:none}:where(.ops-noc) .flag:nth-child(n+3){border-top:1px solid var(--line)}
 :where(.ops-noc) dialog{width:min(100vw,36rem);font-size:1rem}:where(.ops-noc) .inside{padding:1.2rem 1rem 2rem}:where(.ops-noc) .dtitle h1{font-size:1.49rem}:where(.ops-noc) .insHead{padding:0 1rem}
 :where(.ops-noc) .readouts>div{padding:.78rem .63rem}:where(.ops-noc) .readouts b{font-size:1.06rem}:where(.ops-noc) .readouts small{font-size:.7rem}
 :where(.ops-noc) .filters{gap:.3rem}:where(.ops-noc) .filters button{padding:.56rem .65rem;font-size:.82rem}
 :where(.ops-noc) .inside p{font-size:.99rem}
 :where(.ops-noc) textarea,:where(.ops-noc) .search input{font-size:16px}
}
@media(max-width:380px){
 :where(.ops-noc) .seam,:where(.ops-noc) .noc .muted{display:none}:where(.ops-noc) .identity .noc b{font-size:.91rem}:where(.ops-noc) .logo{width:6.58rem}
 :where(.ops-noc) .pick{padding:.32rem}:where(.ops-noc) .pick strong{font-size:.72rem}
 :where(.ops-noc) .cpumini{display:none}:where(.ops-noc) .wcols .name{gap:.37rem}
 :where(.ops-noc) .tbl,:where(.ops-noc) .name{font-size:.78rem}:where(.ops-noc) .cols{font-size:.67rem}
 :where(.ops-noc) .pcols{grid-template-columns:minmax(0,1fr) 2.25rem 2.56rem 3.95rem 4.1rem}
 :where(.ops-noc) .pcols>:last-child{margin-left:.24rem}
 :where(.ops-noc) .tag{font-size:.69rem}:where(.ops-noc) .tag .dot{display:none}
 :where(.ops-noc) .node b{font-size:.73rem}:where(.ops-noc) .node small{font-size:.61rem}
 :where(.ops-noc) .key{font-size:.62rem;gap:.45rem}
 :where(.ops-noc) .lane2 .ico{display:none}
 :where(.ops-noc) .headline b{font-size:1rem}:where(.ops-noc) .panelhead h2{font-size:.94rem}
 :where(.ops-noc) .primary{font-size:.83rem}:where(.ops-noc) .metric small{font-size:.66rem}:where(.ops-noc) .stat .spark{width:28%}
}

.ops-noc{font-size:1rem;position:fixed;inset:0;z-index:30;overflow:auto;isolation:isolate;overscroll-behavior:contain}
.ops-noc:has(dialog[open]){overflow:hidden}
.ops-noc .ico{display:inline-flex;flex-shrink:0;align-items:center;justify-content:center}
.ops-noc .ico svg{height:100%;width:100%;display:block;flex:none}
.ops-noc .headline{min-width:0;overflow:hidden}
.ops-noc .headline>span:last-child,.ops-noc .node>span,.ops-noc .name,.ops-noc .flag span,.ops-noc .noc{min-width:0;overflow:hidden}
.ops-noc .headline b,.ops-noc .headline small,.ops-noc .node small,.ops-noc .node b,.ops-noc .noc span,.ops-noc .clip,.ops-noc .flag b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block}
.ops-noc .noc span{max-width:13rem}.ops-noc .ititle::first-letter{text-transform:uppercase}.ops-noc .follow{overflow:hidden;white-space:nowrap}
.ops-noc .case{min-height:0;overflow:hidden}.ops-noc .casebody{min-height:0}.ops-noc .icopy,.ops-noc .ititle,.ops-noc .clearcase p{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.ops-noc .ititle{-webkit-line-clamp:1}.ops-noc .jump>span:nth-child(2),.ops-noc .step>div,.ops-noc .inside{min-width:0;overflow-wrap:anywhere}
.ops-noc .mlab,.ops-noc .stat,.ops-noc .metric{min-width:0}.ops-noc .plot svg{overflow:hidden}.ops-noc .stat .spark{flex-shrink:1;min-width:0}.ops-noc .stat .long{font-size:1.55rem}
.ops-noc .casebody .case{flex:1 1 auto}.ops-noc .btnrow{flex:none}.ops-noc .light:hover{color:var(--white)}
.ops-noc .subtitle .limit:before{border-color:var(--amber)}.ops-noc .subtitle .dot{margin-left:0}
.ops-noc .plot{position:relative}.ops-noc .empty{margin:auto;color:var(--muted);font-size:.91rem;text-align:center}
.ops-noc .descriptor{font-weight:540;color:var(--muted);font-size:.84rem;margin-left:auto}.ops-noc .case .casetop strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ops-noc .rowbutton{width:100%;display:flex;justify-content:space-between;gap:.5rem;align-items:center;text-align:left}
.ops-noc .inc .panelhead .light{margin-left:.2rem}.ops-noc .node .dot{flex-shrink:0}.ops-noc .node>span.ico{overflow:visible}
.ops-noc .fields{display:flex;flex-wrap:wrap;gap:.42rem}.ops-noc .fields .light{margin:0}.ops-noc .old{filter:grayscale(1);opacity:.82}
.ops-noc .filters{flex-wrap:wrap}.ops-noc .eyebrow{margin:0}.ops-noc .dtitle h1{font-weight:660}.ops-noc .panelhead{flex-shrink:0}
@media(max-width:740px){.ops-noc .noc span{max-width:100%;white-space:normal;overflow-wrap:anywhere}.ops-noc .stat b{font-size:1.86rem}.ops-noc .stat .long{font-size:1.16rem}.ops-noc .identity{min-width:0}.ops-noc .headline b{display:inline}.ops-noc .headline small{white-space:normal}.ops-noc .lane0 .ico,.ops-noc .pcols .ico{display:none}.ops-noc .inc{height:auto}.ops-noc .node>span.ico{flex-shrink:0}.ops-noc .noc b{white-space:nowrap}}
@media(max-width:410px){.ops-noc .identity{gap:.45rem}.ops-noc .identity .logo{width:6.25rem}}
@media(max-width:380px){.ops-noc .node .ico{display:none}}
@media(max-width:350px){.ops-noc .identity .logo{display:none}}`.replace(/([0-9.]+)rem\b/g, "calc($1 * var(--u))");
