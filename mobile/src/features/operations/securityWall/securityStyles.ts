export const securityStyles = `
@media(min-width:1151px) and (min-aspect-ratio:5/4){.ops-noc .sec-app footer{grid-template-columns:repeat(8,minmax(0,1fr))}}
.ops-noc :is(.worker-summary,.worker-decisions){display:flex;flex-direction:column;align-items:stretch;justify-content:space-evenly;flex:1;min-height:0;padding:.18rem 1rem .66rem;gap:.25rem}
.ops-noc .worker-line{display:flex;justify-content:space-between;align-items:center;gap:.42rem;font-size:.95rem;line-height:1.3}
.ops-noc .worker-line>span{color:#c8d3dd}
.ops-noc .worker-line>b{display:flex;align-items:center;gap:.44rem}
.ops-noc .worker-plot{height:34%;min-height:2.85rem;display:grid;place-items:center;border-bottom:1px solid #33414d;background:repeating-linear-gradient(to bottom,#2937437a 0 1px,transparent 1px 33%)}
.ops-noc .worker-plot .spark{width:100%;height:100%;min-width:0;max-width:none}
.ops-noc .worker-domain{font-size:.85rem;color:#efc87c;text-align:left;padding-top:.58rem;border-top:1px solid var(--line)}
.ops-noc .worker-decisions small{text-align:left}
.ops-noc .worker-minutes{border:1px solid var(--line);border-radius:.64rem;margin:1rem 0;padding:.88rem}
.ops-noc .worker-check{margin:.5rem 0;padding:.56rem .9rem;border:1px solid var(--line);border-radius:.55rem}
.ops-noc .worker-check p{line-height:1.52;margin:.7rem 0 .3rem}
.ops-noc .worker-check summary,.ops-noc .worker-minutes summary{cursor:pointer;color:#92c7ff;font-weight:600}
.ops-noc .worker-minutes table{width:100%;border-collapse:collapse;margin:.75rem 0;font-variant-numeric:tabular-nums}
.ops-noc .worker-minutes :is(td,th){font-size:.9rem;line-height:1.6;text-align:right;border-bottom:1px solid var(--line);padding:.24rem 0}
.ops-noc .worker-minutes :is(td,th):first-child{text-align:left}
@media(max-width:400px){.ops-noc .worker-line{font-size:.9rem}.ops-noc .worker-minutes :is(td,th){font-size:.8rem}}
.ops-noc .sec-plan{border:1px solid var(--line);background:#181e24;border-radius:.64rem;padding:.15rem .95rem}
.ops-noc .sec-plan p{padding:.72rem 0;line-height:1.45}
.ops-noc .sec-plan p+p{border-top:1px solid var(--line)}
.ops-noc .sec-plan b{color:#e8f1f8;display:block;margin-bottom:.12rem}
.ops-noc .sec-plan p:last-child b{color:var(--blue)}
.ops-noc .sec-facts{margin:0;padding:0 .92rem;border:1px solid var(--line);background:#181e24;border-radius:.64rem}
.ops-noc .sec-facts div{display:flex;align-items:baseline;justify-content:space-between;padding:.65rem 0;gap:.7rem;font-size:.93rem;flex-wrap:wrap}
.ops-noc .sec-facts div+div{border-top:1px solid var(--line)}
.ops-noc .sec-facts dt{color:#bdcbd6}
.ops-noc .sec-facts dd{margin:0;font-weight:650}
.ops-noc .sec-next{border-left:.16rem solid var(--blue);padding:.15rem .85rem;color:#d4dfe7;line-height:1.5}
.ops-noc .ledger .sec-facts{margin:.8rem 0}
.ops-noc .audit-pane{gap:1rem;overflow-wrap:anywhere}
.ops-noc .audit-pane :is(.dtitle,.audit-pair,.audit-row,.audit-lock>div:first-child){display:flex;align-items:center;justify-content:space-between;gap:.55rem;flex-wrap:wrap}
.ops-noc .audit-pane :is(.audit-pill,.audit-grid small:first-child,.audit-lock b){display:flex;align-items:center;gap:.42rem}
.ops-noc .audit-pane .audit-pill{padding:.31rem .62rem;border-radius:2rem;border:1px solid currentColor;font-size:.86rem}
.ops-noc .audit-pane .lede{margin:0;font-size:1rem;color:#d2dfe8;line-height:1.48}
.ops-noc .audit-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.58rem}
.ops-noc :is(.audit-grid>div,.audit-lock){background:#191f25;border:1px solid #303942;border-radius:.62rem;padding:.9rem}
.ops-noc .audit-grid strong{display:block;font-size:1.1rem;letter-spacing:-.025em;margin:.52rem 0 .18rem}
.ops-noc .audit-grid .ico,.ops-noc .audit-lock .ico{color:var(--blue)}
.ops-noc .audit-lock strong{font-size:.85rem;color:#cfdae4}
.ops-noc .audit-lock small{margin-top:.52rem;line-height:1.52}
.ops-noc .audit-track{height:.34rem;overflow:hidden;border-radius:1rem;background:#35414a;margin-top:.72rem}
.ops-noc .audit-track i{display:block;height:100%;background:var(--blue);border-radius:inherit}
.ops-noc .audit-pair,.ops-noc .audit-row{font-size:.91rem}
.ops-noc .audit-pane :is(.audit-pair span,.audit-empty){color:var(--muted)}
.ops-noc .audit-pane h2{font-size:1.1rem;margin:.3rem 0}
.ops-noc .audit-row,.ops-noc .audit-empty{border-top:1px solid var(--line);padding:.75rem 0 .26rem;margin-top:.65rem}
.ops-noc .audit-row small{margin-top:.2rem}
.ops-noc .audit-pane summary{cursor:pointer;padding:.72rem 0;color:var(--blue);font-weight:620}
@media(max-width:500px){.ops-noc .audit-grid>div{padding:.75rem}.ops-noc .audit-pane small{font-size:.9rem}}
.ops-noc{--orange:#ff994b}
:where(.ops-noc) .logo{height:auto}:where(.ops-noc) .choices{max-height:min(42rem,78dvh);overflow-y:auto}
:where(.ops-noc) .identityrow{grid-template-columns:1.4fr 1.09fr .72fr .93fr}
:where(.ops-noc) .identityrow>:nth-child(2){text-align:left}:where(.ops-noc) .identityrow>:last-child{white-space:nowrap}
:where(.ops-noc) .sequence{display:flex;gap:.2rem;align-items:center;min-height:1.5rem;color:var(--amber)}
:where(.ops-noc) .sequence i{display:inline-block;width:.57rem;height:1.04rem;border-radius:.115rem;background:#333b43}
:where(.ops-noc) .sequence .miss{background:#f2757f}:where(.ops-noc) .sequence .pass{background:var(--green)}:where(.ops-noc) .sequence .pass~.ico{color:var(--green)}:where(.ops-noc) .sequence .ico{width:.95rem;height:.95rem;margin-left:.12rem}
:where(.ops-noc) .edgeplot{position:relative;display:flex;align-items:center;flex:1 1 0;min-height:0;margin:.05rem 1rem;background-image:radial-gradient(#364452a8 .75px,transparent .9px);background-size:.86rem .86rem}
:where(.ops-noc) .gateway{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.2rem;width:30%;height:64%;border:1px solid #554337;background:linear-gradient(140deg,#28231f,#1c2024);border-radius:.66rem}
:where(.ops-noc) .gateway .cloudglyph{color:var(--orange)}:where(.ops-noc) .gateway .ico{width:2.78rem;height:2.78rem;fill:#ff8b2520;stroke-width:1.6}
:where(.ops-noc) .gateway b{font-size:1.74rem;line-height:1.2;letter-spacing:-.045em}:where(.ops-noc) .gateway small{color:#c2cbd5;font-size:.83rem}
:where(.ops-noc) .edgeplot>svg{width:26%;height:100%}:where(.ops-noc) .outcomes{width:44%;height:100%;display:grid;grid-template-rows:repeat(3,1fr);gap:.56rem}
:where(.ops-noc) .outcome{border:1px solid color-mix(in srgb,currentColor 32%,#1a2126);border-radius:.54rem;display:flex;gap:.73rem;align-items:center;padding:.35rem .89rem;background:color-mix(in srgb,currentColor 5%,#161c21);line-height:1.3}
:where(.ops-noc) .outcome small{font-size:.84rem;color:#c5cfd9}:where(.ops-noc) .outcome b{font-size:1.24rem;color:var(--white);letter-spacing:-.04em}:where(.ops-noc) .outcome strong{margin-left:auto;font-size:.96rem}
:where(.ops-noc) .outcome:hover,:where(.ops-noc) .gateway:hover{filter:brightness(1.23)}
:where(.ops-noc) .outcome .ico{width:1.35rem;height:1.35rem}
:where(.ops-noc) .splitfoot{display:flex;justify-content:space-between;margin:.72rem .87rem .63rem;gap:.1rem;align-items:center}
:where(.ops-noc) .splitfoot button{color:#aab6c1;font-size:.81rem;padding:.21rem .2rem;border-radius:.29rem}:where(.ops-noc) .splitfoot b{color:#eef1f5;font-weight:620;margin-right:.21rem;font-size:.92rem}
:where(.ops-noc) .case{text-align:left;width:100%;gap:.47rem}:where(.ops-noc) .case:hover{filter:brightness(1.12)}
:where(.ops-noc) .casebody .btnrow .primary{padding:.46rem .25rem;min-width:0}
:where(.ops-noc) .charts{width:100%;border-radius:0 0 .5rem .5rem;overflow:hidden}
:where(.ops-noc) .approw{grid-template-columns:minmax(0,1fr) 3.4rem 5.25rem 7.35rem}
:where(.ops-noc) .approw .name{font-size:.92rem}:where(.ops-noc) .approw .scope{font-size:.86rem;color:#b6c2cc}
:where(.ops-noc) .approw>:last-child{justify-self:start;margin-left:1.1rem}
:where(.ops-noc) .botrow,:where(.ops-noc) .botobserved,:where(.ops-noc) .botcopy>span,:where(.ops-noc) .partial{display:flex;align-items:center}
:where(.ops-noc) .botrow{flex:1 1 0;min-height:0;padding:.1rem 1rem .64rem;justify-content:space-evenly;gap:.8rem}
:where(.ops-noc) .ring{width:46%;height:100%;max-width:11.8rem;position:relative;display:grid;place-items:center}
:where(.ops-noc) .ring>svg{height:100%;width:100%;position:absolute;inset:0}
:where(.ops-noc) .ring>span{text-align:center}:where(.ops-noc) .ring b{font-size:1.68rem;letter-spacing:-.06em;line-height:1.2;font-weight:670}:where(.ops-noc) .ring small{font-size:.81rem}
:where(.ops-noc) .botcopy{width:48%;display:flex;flex-direction:column;gap:.62rem}
:where(.ops-noc) .botcopy>strong{font-size:.97rem}:where(.ops-noc) .botcopy>span{gap:.44rem;color:#c6d1da;font-size:.91rem}:where(.ops-noc) .botcopy>span b{margin-left:auto;color:#f0f5f8;font-size:1.1rem}
:where(.ops-noc) .botobserved{border-top:1px solid var(--line);gap:.9rem;margin:0 1rem;padding:.85rem .15rem .98rem}
:where(.ops-noc) .botobserved .ico{height:1.54rem;width:1.54rem}
:where(.ops-noc) .botobserved b{font-size:.99rem}:where(.ops-noc) .botobserved small{margin-top:.16rem}:where(.ops-noc) .botobserved strong{font-size:1.55rem;margin-left:auto}
:where(.ops-noc) .partial{flex:1;justify-content:center;flex-direction:column;gap:.5rem}:where(.ops-noc) .partial .ico{color:var(--grey);width:2rem;height:2rem}
:where(.ops-noc) .held .edgeplot circle{visibility:hidden}:where(.ops-noc) .sourceTitle{display:flex;gap:.63rem;align-items:center}:where(.ops-noc) .sourceTitle .dot{margin-top:0}
:where(.ops-noc) .ledger{display:flex;flex-direction:column;gap:.84rem}:where(.ops-noc) .ledger>div{border:1px solid var(--line);border-radius:.51rem;padding:.87rem;background:#191e23}:where(.ops-noc) .ledger p{margin-top:.27rem;font-size:.91rem}
:where(.ops-noc) .inside .primary:disabled{color:#909da5;background:#21262b}
@media(prefers-reduced-motion:reduce){:where(.ops-noc) .edgeplot circle{display:none}}
@media(min-width:1151px){
 :where(.ops-noc) .panel{min-height:0}:where(.ops-noc) .casebody{min-height:0}
 :where(.ops-noc) .sec-app{min-height:58.5rem}
 :where(.ops-noc) .panel.inc .ititle{font-size:1.17rem}
 :where(.ops-noc) .case{padding:.64rem .95rem}
 :where(.ops-noc) .headline b{font-size:1.15rem}:where(.ops-noc) .stat .spark{width:37%}
}
@media(min-width:741px) and (max-width:1150px){
 :where(.ops-noc) .outcome{padding:.25rem .48rem;gap:.48rem}:where(.ops-noc) .outcome strong{font-size:.85rem}
 :where(.ops-noc) .sequence i{width:.5rem}:where(.ops-noc) .identityrow{grid-template-columns:minmax(0,1fr) 5.5rem 4rem 5.08rem}
 :where(.ops-noc) .approw{grid-template-columns:minmax(0,1fr) 3rem 4.3rem 6.4rem}:where(.ops-noc) .approw>:last-child{margin-left:.57rem}
 :where(.ops-noc) .approw .name{font-size:.86rem}:where(.ops-noc) .botrow{gap:.52rem}
 :where(.ops-noc) .metric .mlab{white-space:nowrap}:where(.ops-noc) .sec-app .flag{padding-left:1rem}
}
@media(min-width:741px) and (max-width:920px){
 :where(.ops-noc) .outcome .ico,:where(.ops-noc) .approw .name .ico{display:none}:where(.ops-noc) .edgeplot>svg{width:21%}:where(.ops-noc) .outcomes{width:49%}
 :where(.ops-noc) .panelhead{gap:.36rem;padding:0 .72rem}:where(.ops-noc) .panelhead h2{font-size:1rem}
 :where(.ops-noc) .sequence i{width:.42rem}:where(.ops-noc) .identityrow{grid-template-columns:minmax(0,1fr) 4.55rem 3.45rem 4.38rem}
 :where(.ops-noc) .approw .name{font-size:.8rem}:where(.ops-noc) .approw{grid-template-columns:minmax(0,1fr) 2.73rem 3.72rem 5.15rem}:where(.ops-noc) .approw>:last-child{margin-left:.3rem}
 :where(.ops-noc) .tag{font-size:.74rem}:where(.ops-noc) .mlab .ico{height:.85rem;width:.85rem}:where(.ops-noc) .cols{font-size:.71rem}
 :where(.ops-noc) .metric .mlab{font-size:.77rem}:where(.ops-noc) .sec-app .metric{padding:.5rem .62rem}
 :where(.ops-noc) .gateway b{font-size:1.48rem}:where(.ops-noc) .gateway small,:where(.ops-noc) .splitfoot button{font-size:.7rem}:where(.ops-noc) .splitfoot b{font-size:.82rem}
}
@media(max-width:740px){
 :where(.ops-noc) .noc b{font-size:1rem}:where(.ops-noc) .pick>span:nth-child(2){min-width:0}:where(.ops-noc) .sec-app .headline b{font-size:1rem}
 :where(.ops-noc) .identityrow{grid-template-columns:minmax(0,1fr) 5.65rem 3.8rem 4.7rem}:where(.ops-noc) .cols,:where(.ops-noc) .tbl{padding:0 .8rem;gap:.26rem}
 :where(.ops-noc) .sequence i{width:.53rem}:where(.ops-noc) .sequence{gap:.16rem}
 :where(.ops-noc) .approw{grid-template-columns:minmax(0,1fr) 2.74rem 3.96rem 5.4rem}:where(.ops-noc) .approw .name{font-size:.81rem}:where(.ops-noc) .approw>:last-child{margin-left:.43rem}
 :where(.ops-noc) .approw .scope{font-size:.76rem}:where(.ops-noc) .approw .name .ico{display:none}
 :where(.ops-noc) .outcome{padding:.25rem .52rem;gap:.36rem}:where(.ops-noc) .outcome strong{font-size:.83rem}:where(.ops-noc) .outcome small{font-size:.77rem}
 :where(.ops-noc) .outcome .ico{width:1.03rem;height:1.03rem}:where(.ops-noc) .outcome b{font-size:1.1rem}
 :where(.ops-noc) .gateway b{font-size:1.54rem}:where(.ops-noc) .gateway small{font-size:.73rem}:where(.ops-noc) .edgeplot>svg{width:22%}:where(.ops-noc) .outcomes{width:48%}
 :where(.ops-noc) .splitfoot{margin:.74rem .61rem}:where(.ops-noc) .splitfoot button{font-size:.72rem}:where(.ops-noc) .splitfoot b{font-size:.81rem}
 :where(.ops-noc) .db{height:22.3rem}:where(.ops-noc) .ring{max-width:11rem}:where(.ops-noc) .mlab .ico{display:none}:where(.ops-noc) .mlab{font-size:.84rem}:where(.ops-noc) .inc .case{gap:.47rem}
 :where(.ops-noc) .sec-app .metric:nth-child(4) .spark{width:23%}:where(.ops-noc) .sec-app .metric:nth-child(4) .unit{font-size:.8rem}
 :where(.ops-noc) .pick small{font-size:.59rem}
 :where(.ops-noc) .sec-app .choices{max-height:78dvh}
 :where(.ops-noc) .timelinegrid>div{font-size:.79rem}
}
@media(max-width:430px){
 :where(.ops-noc) .identity .seam{display:none}:where(.ops-noc) .identity .noc .muted{display:none}:where(.ops-noc) .identity{gap:.51rem}
 :where(.ops-noc) .identity .logo{width:6.6rem}:where(.ops-noc) .pick{gap:.19rem}:where(.ops-noc) .pick strong{font-size:.72rem}
 :where(.ops-noc) .identityrow{grid-template-columns:minmax(0,1fr) 4.7rem 3.42rem 4.5rem}
 :where(.ops-noc) .identityrow .name{font-size:.8rem}:where(.ops-noc) .sequence i{width:.46rem}
 :where(.ops-noc) .name{gap:.38rem}:where(.ops-noc) .approw .name{font-size:.78rem}:where(.ops-noc) .approw{grid-template-columns:minmax(0,1fr) 2.37rem 3.34rem 4.8rem}:where(.ops-noc) .approw>:last-child{margin-left:.22rem}
 :where(.ops-noc) .approw .scope{font-size:.71rem}:where(.ops-noc) .approw .tag{font-size:.71rem}:where(.ops-noc) .sec-app .edgeplot{margin:.12rem .67rem}
 :where(.ops-noc) .outcome .ico{display:none}
}
@media(max-width:360px){
 :where(.ops-noc) .identity .logo{width:5.27rem}:where(.ops-noc) .identity .noc b{font-size:.79rem}:where(.ops-noc) .pick small{font-size:.57rem}
 :where(.ops-noc) .sec-app .pick strong{font-size:.65rem}:where(.ops-noc) .identity .noc b{white-space:nowrap}:where(.ops-noc) .sec-app .tbtn{width:2.13rem;height:2.13rem}
 :where(.ops-noc) .identityrow{grid-template-columns:minmax(0,1fr) 4.17rem 3rem 4.01rem}:where(.ops-noc) .identityrow .name,:where(.ops-noc) .identityrow b{font-size:.72rem}
 :where(.ops-noc) .sequence i{width:.39rem}:where(.ops-noc) .sequence .ico{width:.73rem}:where(.ops-noc) .sec-app .identityrow .name .dot{display:none}
 :where(.ops-noc) .approw .name{font-size:.73rem}:where(.ops-noc) .approw{grid-template-columns:minmax(0,1fr) 2.18rem 3.35rem 4rem}
 :where(.ops-noc) .approw .tag .dot{display:none}:where(.ops-noc) .tag{font-size:.67rem}:where(.ops-noc) .approw .tag{font-size:.67rem}
 :where(.ops-noc) .sec-app .panelhead{padding:0 .58rem;gap:.41rem}:where(.ops-noc) .panelhead small{font-size:.63rem}:where(.ops-noc) .sec-app .light{font-size:.69rem;padding:.48rem}
 :where(.ops-noc) .gateway b{font-size:1.23rem}:where(.ops-noc) .gateway small{font-size:.62rem}:where(.ops-noc) .splitfoot button{font-size:.64rem}:where(.ops-noc) .splitfoot b{font-size:.7rem}
 :where(.ops-noc) .sec-app .stat .spark{display:none}:where(.ops-noc) .outcome small,:where(.ops-noc) .outcome strong{font-size:.72rem}:where(.ops-noc) .sec-app .metric small{font-size:.67rem}
 :where(.ops-noc) .ring b{font-size:1.25rem}:where(.ops-noc) .botrow{padding-left:.5rem;padding-right:.5rem}:where(.ops-noc) .inside .actionbar{flex-wrap:wrap}
}


:where(.ops-noc) .sequence .locked{background:var(--amber)}
:where(.ops-noc) .outcome>span:last-child{display:flex;align-items:center;justify-content:space-between;min-width:0;flex:1}
:where(.ops-noc) .botcopy .dot{flex-shrink:0}:where(.ops-noc) .gateway b{max-width:100%;overflow:hidden;text-overflow:ellipsis}
:where(.ops-noc) .charts .subtitle>span:first-child{display:flex;gap:.45rem;align-items:center}
:where(.ops-noc) .sec-plot{position:relative;min-height:0;border-bottom:1px solid #34404c;background:repeating-linear-gradient(to bottom,#2f383f70,#2f383f70 1px,transparent 1px,transparent 50%)}
:where(.ops-noc) .sec-plot svg{position:absolute;inset:0}
:where(.ops-noc) .sec-plot small{position:absolute;top:42%;left:0;width:100%;text-align:center}
:where(.ops-noc) .axis{padding-left:0}:where(.ops-noc) .partial{width:100%}:where(.ops-noc) .sec-app .tools .pick{min-height:2.75rem;padding:.38rem .83rem}
:where(.ops-noc) .pick .ico{height:1.2rem;width:1.2rem}
:where(.ops-noc) .sec-ack,:where(.ops-noc) .sec-wait{display:flex;flex-direction:column;gap:1rem}
:where(.ops-noc) .sec-ack textarea{width:100%;border:1px solid #37424c;border-radius:.4rem;background:#1f252d;color:var(--white);padding:.62rem}
:where(.ops-noc) .sec-wait{min-height:100dvh;align-items:center;justify-content:center;text-align:center;padding:1.5rem}
:where(.ops-noc) .sec-wait .btnrow{width:min(25rem,100%)}
:where(.ops-noc) .sec-warning{position:absolute;bottom:1rem;left:50%;transform:translateX(-50%);background:#27333f;padding:1rem;border-radius:.8rem}
:where(.ops-noc) .sec-app .pick strong{font-size:.96rem}:where(.ops-noc) .clock>div{font-size:.82rem}
@media(max-width:740px){
:where(.ops-noc) header{grid-template-columns:1fr;grid-template-areas:"id" "tl" "hl";padding:.86rem}
:where(.ops-noc) .tools{justify-content:space-between}:where(.ops-noc) .sec-app .tools .pick{margin-right:auto}
:where(.ops-noc) header .clock{display:block;position:absolute;right:1rem;top:.8rem}
:where(.ops-noc) header .clock b{font-size:1rem}:where(.ops-noc) .identity{min-height:2.8rem}
:where(.ops-noc) .flag b{font-size:.83rem}:where(.ops-noc) .sec-app .pick strong{font-size:.9rem}
}
@media(max-width:360px){:where(.ops-noc) .sec-app .tools .pick{padding:.4rem}:where(.ops-noc) .sec-app .tools .pick>.ico{display:none}}
`.replace(/([0-9.]+)rem\b/g, "calc($1 * var(--u))");
