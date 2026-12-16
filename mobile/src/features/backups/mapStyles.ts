export const mapStyles = `
.backup-noc .bm-area{--h:72px;--green:#7ae5b4;--blue:#8fbfff;--red:#ff8287;line-height:1.22;letter-spacing:0}
.backup-noc .bm-area small{line-height:1.4;color:#a2afc0}
.backup-noc .bm-area svg,.backup-noc .bm-journey svg{display:block;flex-shrink:0}
.backup-noc button.bm-tile,.backup-noc button.bm-dest{justify-content:flex-start;line-height:1.2}
.backup-noc button.bm-tile{border-left:3px solid var(--accent)}
.backup-noc .bm-start{position:absolute;width:7px;height:7px;left:-3px;border-radius:50%;background:currentColor}
.backup-noc .bm-tip{position:absolute;right:-1px;top:calc(50% - 6px);border-left:10px solid currentColor;border-top:6px solid transparent;border-bottom:6px solid transparent}
.backup-noc .bm-review{--c:#ffc470}
.backup-noc .bm-unknown{--c:#b3c1d0}
.backup-noc .bm-history{padding:0 20px 16px}
.backup-noc .bm-scroll{overflow-x:auto;margin-block:10px}
.backup-noc .bm-days{display:grid;grid-template-columns:185px;grid-auto-columns:minmax(14px,1fr);grid-auto-flow:column;align-items:center;gap:4px;padding:9px 0;border-top:1px solid var(--line);font-size:12px}
.backup-noc .bm-days button:first-child{justify-content:flex-start}
.backup-noc .bm-days small{text-align:center;font-size:10px}
.backup-noc .bm-days .bm-cell{background:var(--color);height:20px;border-radius:3px}
.backup-noc .bm-days .grey{background:#303942}
.backup-noc .bm-days button:hover{filter:brightness(1.3)}
.backup-noc .bm-choice{padding:14px 0;border-bottom:1px solid var(--edge);width:100%;font-weight:bold}
.backup-noc .bm-choice small{display:block;margin-top:4px;font-weight:400}
.backup-noc .bm-overview{gap:0}
.backup-noc .bm-overview>.metrics{margin-bottom:14px}
.backup-noc .bm-workspace{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-items:start}
.backup-noc .bm-workspace .attention{overflow-wrap:anywhere}
.backup-noc.wall .bm-workspace .attention .callout{display:block}
@media(min-width:1240px){
.backup-noc .bm-workspace{grid-template-columns:minmax(0,1fr) clamp(324px,28%,560px)}
.backup-noc .bm-workspace .attention{position:sticky;top:78px}
}
.backup-noc .bm-finding>div{min-width:0;overflow-wrap:anywhere}
.backup-noc .bm-finding .link{flex-shrink:0}
.backup-noc.wall .bm-finding p{font-size:15px}
@media(max-width:610px){
.backup-noc .bm-finding>div{flex-basis:calc(100% - 32px)}
.backup-noc .bm-finding{flex-wrap:wrap}
}
.backup-noc .bm-panel{margin-top:14px}
.backup-noc .bm-panel summary{padding:14px 20px;cursor:pointer;font-weight:700}
.backup-noc .bm-panel>.split{padding:12px}
.backup-noc.map-open:not(.wall) main{padding-inline:3%}
.backup-noc.map-open:not(.wall) header{padding-inline:3%;height:64px}
.backup-noc.map-open:not(.wall) h1{font-size:28px}
.backup-noc.map-open .count{background:#48292f;color:#ffa1a4}
.backup-noc.map-open .intro .row{justify-content:flex-end}
.backup-noc .bm-sim{font-weight:bold;color:var(--red)}
@media(max-width:939px){
.backup-noc.map-open:not(.wall) header{height:auto}
.backup-noc.map-open .intro .row{justify-content:flex-start}
}
@media(max-width:760px){
.backup-noc .bm-area .bm-route button{justify-content:center}
.backup-noc .bm-days{grid-template-columns:126px}
.backup-noc .bm-history{padding-inline:10px}
.backup-noc.map-open .intro>.row>*{flex:none}
.backup-noc.map-open:not(.wall) h1{font-size:23px}
.backup-noc.map-open header nav{gap:6px;height:39px;justify-content:space-between}
.backup-noc.map-open header nav button{font-size:11px;gap:4px;padding:0}
.backup-noc.map-open header nav .ico{display:none}
.backup-noc.map-open .intro .row{gap:7px}
.backup-noc.map-open .intro .btn{font-size:0;gap:0;padding:8px}
}
@media(min-width:941px) and (max-height:910px){
.backup-noc.map-open:not(.wall) main{padding-top:16px}
.backup-noc.map-open:not(.wall) .intro{margin-bottom:13px}
}
.backup-noc details.bm-coverage>summary{font:inherit;color:inherit;cursor:pointer;background:none;border:none;padding:0}
.backup-noc details.bm-coverage>summary{list-style:none}
.backup-noc details.bm-coverage>summary::-webkit-details-marker{display:none}
.backup-noc details.bm-coverage>summary:focus-visible{outline:2px solid #8dd8ff;outline-offset:2px}
.backup-noc .bm-ic{width:18px;height:18px;vertical-align:middle}
.backup-noc .bm-chip,.backup-noc .bm-filter,.backup-noc .bm-grouphead,.backup-noc .bm-tile,.backup-noc .bm-dest,.backup-noc .bm-pill,.backup-noc .bm-label,.backup-noc details.bm-coverage>summary,.backup-noc .bm-switch,.backup-noc .bm-legend{display:flex;align-items:center}
.backup-noc .bm-dot{width:7px;height:7px;border-radius:50%;display:inline-block;background:currentColor;flex:none}
.backup-noc details.bm-coverage>summary,.backup-noc .bm-grouphead{justify-content:space-between;gap:12px}
.backup-noc .bm-switch{gap:10px;font-size:12px;font-weight:bold;color:#d9dfe7;padding:10px 13px;border:1px solid #38404a;border-radius:8px;background:#1a1f26}
.backup-noc .bm-track{width:30px;height:17px;background:#434d59;border-radius:11px;padding:3px}
.backup-noc .bm-track:after{content:"";display:block;width:11px;height:11px;border-radius:50%;background:#f1f6fb;transition:.2s}
.backup-noc .bm-switch[aria-pressed=true] .bm-track{background:#d34f58}
.backup-noc .bm-switch[aria-pressed=true] .bm-track:after{transform:translateX(13px)}
.backup-noc .bm-frame,.backup-noc details.bm-coverage{background:#161b21;border:1px solid var(--edge);border-radius:15px;overflow:hidden}
.backup-noc .bm-tools{padding:13px 20px;border-bottom:1px solid var(--edge);display:flex;align-items:center;justify-content:space-between;gap:9px}
.backup-noc .bm-tools h2,.backup-noc .bm-label,.backup-noc .bm-legend{gap:9px}
.backup-noc .bm-tools h2{display:flex;align-items:center}
.backup-noc .bm-tools h2 svg{color:var(--green)}
.backup-noc .bm-filter{gap:4px}
.backup-noc .bm-chip{padding:8px 12px;border-radius:7px;gap:8px;font-size:12px;color:#bac5d2;border:1px solid transparent}
.backup-noc .bm-chip.bm-active,.backup-noc .bm-chip:hover{background:#282f38;color:white;border-color:#3b4551}
.backup-noc .bm-chip b{font-variant-numeric:tabular-nums}
.backup-noc .bm-ok{--c:var(--green)}
.backup-noc .bm-saved{--c:var(--blue)}
.backup-noc .bm-bad{--c:var(--red)}
.backup-noc .bm-chip .bm-dot{color:var(--c)}
.backup-noc .bm-map{background-color:#11161c;background-image:radial-gradient(#26303b 0.75px,transparent .95px);background-size:15px 15px;padding:0 24px 16px}
.backup-noc .bm-grouphead,.backup-noc .bm-route{display:grid;grid-template-columns:27% 1fr 38%;gap:0}
.backup-noc .bm-grouphead{height:49px;color:#c2cbd7;font-size:11px;letter-spacing:1.25px;font-weight:bold;text-transform:uppercase}
.backup-noc .bm-grouphead span{display:flex;align-items:center;gap:9px}
.backup-noc .bm-grouphead span:nth-child(2){justify-content:center}
.backup-noc .bm-grouphead svg{width:16px;color:#90a3b7}
.backup-noc .bm-route{width:100%;height:var(--h);text-align:left;position:relative;align-items:center;isolation:isolate}
.backup-noc .bm-tile,.backup-noc .bm-dest{height:calc(var(--h) - 9px);border-radius:10px;border:1px solid #343d48;background:linear-gradient(105deg,#1f262f,#1b2129);padding:0 14px;gap:13px;min-width:0;box-shadow:0 3px 7px #080d1226;transition:.17s}
.backup-noc .bm-tile{border-left:3px solid var(--accent);background:linear-gradient(108deg,color-mix(in srgb,var(--accent) 10%,#1a2028),#1b2129 60%)}
.backup-noc .bm-tall{height:calc(2 * var(--h) - 9px);align-self:start;margin-top:4.5px;z-index:2}
.backup-noc .bm-route.bm-fork{z-index:2}
.backup-noc .bm-route.bm-fork>.bm-tile{position:absolute;top:0;width:27%}
.backup-noc .bm-fork>.bm-link{grid-column:2}
.backup-noc .bm-tile b,.backup-noc .bm-dest b{display:block;font-size:14px;letter-spacing:-.33px}
.backup-noc .bm-tile small,.backup-noc .bm-dest small{display:block;margin-top:4px;font-size:11.7px}
.backup-noc .bm-art{width:45px;height:48px;filter:drop-shadow(0 3px 4px #070b1050)}
.backup-noc .bm-branchpill{display:block;margin-top:10px;width:max-content;font-size:10px;font-weight:bold;color:#a7dfca;background:#243d37;padding:4px 7px;border-radius:4px}
.backup-noc .bm-dest{position:relative;border-color:color-mix(in srgb,var(--c) 19%,#222932);background:linear-gradient(90deg,#1c222a 35%,color-mix(in srgb,var(--c) 5%,#191f26));padding-right:11px;gap:11px}
.backup-noc .bm-bad .bm-dest{background:linear-gradient(105deg,#241f27,#291e25);border-color:#66393f}
.backup-noc .bm-bad .bm-dest small,.backup-noc .bm-bad .bm-time small{color:#ffa3a5}
.backup-noc .bm-dest>.bm-ic{color:#85929e;width:15px}
.backup-noc .bm-pill{font-size:11px;font-weight:700;gap:5px;white-space:nowrap;padding:5px 9px;border-radius:6px;background:color-mix(in srgb,var(--c) 11%,#191e26);color:var(--c);width:max-content;margin-left:auto}
.backup-noc .bm-pill svg{width:14px;height:14px}
.backup-noc .bm-route:hover .bm-dest,.backup-noc .bm-route:focus-visible .bm-dest,.backup-noc .bm-route:hover .bm-tile{border-color:var(--c);filter:brightness(1.1)}
.backup-noc .bm-route:hover .bm-time{background:#25303b}
.backup-noc .bm-link{position:relative;gap:0;height:100%;display:grid;place-items:center;min-width:0;color:var(--c)}
.backup-noc .bm-wire{position:absolute;width:100%;height:100%;inset:0;overflow:visible;pointer-events:none}
.backup-noc .bm-time{position:relative;z-index:1;padding:5px 13px;text-align:center;background:#141b21;border-radius:7px;border:1px solid color-mix(in srgb,var(--c) 26%,#1c232c);line-height:1.25;font-weight:700;font-size:12.5px;letter-spacing:-.1px;font-variant-numeric:tabular-nums}
.backup-noc .bm-time small{display:block;font-weight:400;font-size:11px;margin-top:2px}
.backup-noc .bm-bad .bm-time{background:#271d23}
.backup-noc .bm-mapfoot{min-height:43px;border-top:1px solid var(--edge);font-size:11.5px;padding:10px 22px;gap:18px;color:#acb8c7;display:flex;align-items:center}
.backup-noc .bm-legend i{width:22px;border-top:2px solid var(--green)}
.backup-noc .bm-legend i.bm-dashed{border-top:2px dashed var(--red)}
.backup-noc .bm-hint{margin-left:auto}
.backup-noc details.bm-coverage{margin-top:14px}
.backup-noc details.bm-coverage>summary{padding:18px 21px;cursor:pointer}
.backup-noc details.bm-coverage>summary:hover{background:#1c222a}
.backup-noc details.bm-coverage[open] summary>.bm-ic{transform:rotate(180deg)}
.backup-noc .bm-label{font-size:15px;font-weight:700;letter-spacing:-.3px}
.backup-noc .bm-label svg{color:#a5b8ca}
.backup-noc .bm-summaryInfo{margin-left:auto;display:flex;align-items:center;gap:12px;color:#afbbca;font-size:12px}
.backup-noc .bm-meter{display:flex;gap:3px}
.backup-noc .bm-meter i{height:13px;width:10px;border-radius:2px;background:var(--c)}
.backup-noc .bm-note{padding:14px;background:#202730;border-radius:9px;font-size:13px}
.backup-noc .bm-note p{margin-top:5px}
.backup-noc .bm-evidence[open]+.bm-logs{display:none}
.backup-noc .bm-evidence summary{cursor:pointer;font-weight:700;padding:10px 0}
.backup-noc .bm-evidence[open]{display:grid;gap:12px}
.backup-noc .drawer .spread{padding:7px 0;border-bottom:1px solid var(--line);font-size:13px}
.backup-noc .drawer .spread b{text-align:right}
.backup-noc .drawer .bm-journey{margin:8px 0}
.backup-noc .bm-journey{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;justify-items:center;text-align:center;background:#10161c;border-radius:12px;border:1px solid #303945;padding:20px 10px;margin:23px 0;font-size:12px}
.backup-noc .bm-journey svg{margin:0 auto 7px;color:var(--c)}
.backup-noc .bm-motion{animation:backupTravel 3s linear infinite}
@keyframes backupTravel{to{stroke-dashoffset:-130}}
@media(prefers-reduced-motion:reduce){
.backup-noc .bm-motion{animation:none}
}
@media(min-width:1500px){
.backup-noc .bm-area{--h:clamp(66px,6.6vh,78px)}
.backup-noc .bm-tile b,.backup-noc .bm-dest b{font-size:15px}
.backup-noc .bm-tile small,.backup-noc .bm-dest small,.backup-noc .bm-time small,.backup-noc .bm-chip{font-size:13px}
}
.backup-noc .bm-frame{container:backup-map / inline-size}
@container backup-map (max-width:1150px){
.backup-noc .bm-grouphead,.backup-noc .bm-route{grid-template-columns:28% 1fr 41%}
.backup-noc .bm-route.bm-fork>.bm-tile{width:28%}
.backup-noc .bm-map{padding:0 15px 12px}
.backup-noc .bm-art{width:34px}
.backup-noc .bm-tile,.backup-noc .bm-dest{padding:0 9px;gap:8px}
.backup-noc .bm-pill{padding:5px 6px}
.backup-noc .bm-time{padding:4px 7px;font-size:11.5px}
.backup-noc .bm-tile b,.backup-noc .bm-dest b{font-size:13px}
.backup-noc .bm-dest small,.backup-noc .bm-tile small{font-size:11px}
}
@media(max-width:940px){
.backup-noc .bm-hint,.backup-noc .bm-dest>.bm-ic,.backup-noc .bm-branchpill{display:none}
.backup-noc .bm-map{padding:0 10px 12px}
.backup-noc .bm-chip{padding:7px}
.backup-noc .bm-tools{padding:12px}
.backup-noc .bm-dest{display:grid;grid-template-columns:auto 1fr;gap:2px 7px}
.backup-noc .bm-dest>.bm-art{grid-row:span 2}
.backup-noc .bm-dest small{display:none}
.backup-noc .bm-dest b{align-self:end}
.backup-noc .bm-dest .bm-pill{margin:0;padding:0;background:none}
.backup-noc .bm-grouphead,.backup-noc .bm-route{grid-template-columns:32% 1fr 32%}
.backup-noc .bm-route.bm-fork>.bm-tile{width:32%}
.backup-noc .bm-time{font-size:11px}
.backup-noc .bm-grouphead{letter-spacing:.4px;font-size:10px}
}
@media(max-width:760px){
.backup-noc .bm-switch{padding:7px 9px}
.backup-noc .bm-tools{flex-wrap:wrap;gap:6px}
.backup-noc .bm-tools h2{display:none}
.backup-noc .bm-filter{width:100%;display:grid;grid-template-columns:1fr 1fr}
.backup-noc .bm-chip{justify-content:center;font-size:12px}
.backup-noc .bm-grouphead{grid-template-columns:1fr 1fr;height:40px}
.backup-noc .bm-grouphead span:nth-child(2){display:none}
.backup-noc .bm-grouphead span:last-child{justify-content:end}
.backup-noc .bm-map{padding:0 10px 7px}
.backup-noc .bm-route,.backup-noc .bm-route.bm-fork{display:grid;grid-template-columns:1fr 30px 1fr;min-height:111px;height:auto;margin-bottom:10px;padding-bottom:32px;border:1px solid #34404b;border-radius:9px;background:#1b222b;overflow:hidden}
.backup-noc .bm-route .bm-tile,.backup-noc .bm-route.bm-fork>.bm-tile,.backup-noc .bm-dest{position:static;display:flex;flex-direction:column;justify-content:center;text-align:center;height:100%;width:auto;padding:4px 1px;gap:0;background:none;border:0;box-shadow:none;margin:0}
.backup-noc .bm-route .bm-dest{background:none;filter:none}
.backup-noc .bm-tile b,.backup-noc .bm-dest b{font-size:11.5px;letter-spacing:-.25px}
.backup-noc .bm-tile small,.backup-noc .bm-dest small{display:block;font-size:10px;margin-top:2px}
.backup-noc .bm-art{width:30px;height:33px}
.backup-noc .bm-link{position:static}
.backup-noc .bm-link .bm-wire{width:30px;left:calc(50% - 15px);top:6px;height:58px}
.backup-noc .bm-time,.backup-noc .bm-bad .bm-time,.backup-noc .bm-route:hover .bm-time{display:flex;align-items:center;gap:6px;position:absolute;bottom:0;left:0;width:100%;border:0;border-radius:0;background:color-mix(in srgb,var(--c) 7%,#141a20);padding:0 9px;height:32px;font-size:11px}
.backup-noc .bm-time small{margin:0;font-size:10px}
.backup-noc .bm-dest .bm-pill{position:absolute;right:9px;bottom:8px;z-index:3;font-size:10.5px}
.backup-noc .bm-mapfoot{padding:10px;gap:11px;font-size:10px}
.backup-noc .bm-summaryInfo .bm-meter{display:none}
.backup-noc .bm-summaryInfo{font-size:11px}
.backup-noc .bm-label{font-size:13px}
.backup-noc details.bm-coverage>summary{padding:15px 11px}
}
@media(max-width:760px){
.backup-noc .bm-link .bm-start{left:calc(50% - 16px);top:32px!important;width:6px;height:6px}
.backup-noc .bm-link .bm-tip{right:calc(50% - 16px);top:29px}
.backup-noc .bm-link .bm-motion{display:none}
.backup-noc .bm-route .bm-time small{font-size:10px}
}
@media(max-width:370px){
.backup-noc .bm-dest b,.backup-noc .bm-tile b{font-size:10.5px}
.backup-noc .bm-tile small,.backup-noc .bm-dest small{font-size:9px}
.backup-noc .bm-map{padding:0 6px 7px}
.backup-noc .bm-route .bm-time{font-size:10px;padding-left:6px}
.backup-noc .bm-route .bm-time small{font-size:9px}
.backup-noc .bm-dest .bm-pill{right:6px}
}
@media(min-width:941px) and (max-height:910px){
.backup-noc.map-open:not(.wall) .intro{min-height:50px}
.backup-noc.map-open:not(.wall) .metric{padding-block:10px;min-height:100px;gap:5px}
.backup-noc .bm-area{--h:63px}
.backup-noc .bm-grouphead{height:41px}
.backup-noc .bm-tools{padding:9px 20px}
.backup-noc .bm-map{padding-bottom:11px}
.backup-noc details.bm-coverage>summary{padding:14px 20px}
.backup-noc .bm-mapfoot{min-height:39px}
.backup-noc .bm-art{height:42px}
}
`;
