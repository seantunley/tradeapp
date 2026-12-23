// Inline row between the header and the board. The wall scrolls as a unit when expanded.
export const diagnosticStyles = `
@media(min-width:1151px) and (min-aspect-ratio:5/4){
  .ops-noc .app:has(>.noc-diag){height:auto;min-height:100dvh;grid-template-rows:calc(4.85 * var(--u)) auto minmax(calc(51 * var(--u)),1fr)}
}
@media(min-width:1151px) and (min-aspect-ratio:5/4){
  .ops-noc .app:has(>.noc-diag:not(.diag-open)){height:100dvh;grid-template-rows:calc(4.85 * var(--u)) auto minmax(0,1fr)}
}
@media(min-width:1161px){
  .billing-noc #wall:has(>.noc-diag){height:auto;min-height:100dvh;grid-template-rows:calc(4.87 * var(--u)) auto minmax(calc(51 * var(--u)),1fr)}
}
@media(min-width:1161px) and (min-aspect-ratio:5/4){
  .billing-noc #wall:has(>.noc-diag:not(.diag-open)){height:100dvh;grid-template-rows:calc(4.87 * var(--u)) auto minmax(0,1fr)}
  .billing-noc #panels{grid-template-rows:repeat(2,minmax(0,1fr))}
}
@media(max-width:1160px){
  .billing-noc #wall:has(>.noc-diag){grid-template-rows:auto auto 1fr}
}
.noc-diag{min-width:0;background:#131a20;border-bottom:1px solid #303840;color:#e2e9f0;
  font-size:clamp(13px,calc(.9 * var(--u)),24px);line-height:1.42}
.noc-diag .diag-strip,.noc-diag .diag-actions{display:flex;gap:.65em;align-items:center}
.noc-diag .diag-strip{padding:.45em 1.25em}
.noc-diag .diag-signal,.noc-diag .diag-status{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.noc-diag .diag-strip>strong{white-space:nowrap}
.noc-diag .diag-signal{border-left:1px solid #3c4550;padding-left:.8em;font-weight:650;max-width:34%}
.noc-diag .diag-status{margin-left:auto;color:#b4c1cf}
.noc-diag button{border:1px solid #36404b;border-radius:6px;background:#212b35;color:#edf2f8;
  font:inherit;line-height:1.3;white-space:nowrap;padding:.42em .8em}
.noc-diag button:hover:not(:disabled){border-color:#83c7b6;background:#273e40}
.noc-diag button:disabled{opacity:.5}
.noc-diag .diag-direct,.noc-diag .diag-link{color:#93caff;background:transparent;border-color:transparent}
.noc-diag .diag-link{margin-top:4px;padding:.18em 0}
.noc-diag .diag-run{font-weight:650;color:#88ebce;border-color:#355953;background:#1c3332}
.noc-diag .diag-indicators{display:flex;align-items:center;gap:.3em;min-width:0}
.noc-diag .diag-indicators button{background:#1b242d;font-size:.93em;padding:.35em .58em;color:#b9c8d6}
.noc-diag .diag-indicators b{color:#edf2f8}
.noc-diag .diag-measures{display:grid;gap:.35em;margin-bottom:1.1em}
.noc-diag .diag-measures button{display:flex;justify-content:space-between;gap:.8em;white-space:normal}
.noc-diag .diag-passes{margin-top:1em;color:#b0daca}
.noc-diag .diag-passes summary{cursor:pointer}
.noc-diag .diag-detail{display:grid;grid-template-columns:1.13fr 1fr .93fr;border-top:1px solid #2d3741;
  background:#161c23;overflow-wrap:anywhere}
.noc-diag .diag-detail>div{min-width:0;padding:1.25em;border-right:1px solid #303942}
.noc-diag .diag-heading{display:block;text-transform:uppercase;letter-spacing:.09em;color:#acbac9;font-size:.82em;margin-bottom:.62em}
.noc-diag .diag-title{display:block;font-size:1.18em}
.noc-diag .diag-detail p{color:#c0cbd7;margin:.42em 0 1.1em;line-height:1.48}
.noc-diag .diag-actions{flex-wrap:wrap}
.noc-diag .diag-event{display:flex;justify-content:space-between;gap:1em;align-items:baseline;padding:.68em 0;border-bottom:1px solid #303942}
.noc-diag .diag-event time{white-space:nowrap;color:#acbac9;font-size:.91em}
@media(max-width:1350px){
  .noc-diag .diag-strip{gap:.4em}
  .noc-diag .diag-indicators button{padding:.32em}
}
@media(max-width:1150px){
  .noc-diag .diag-indicators{order:6;flex-wrap:wrap}
  .noc-diag .diag-strip{flex-wrap:wrap}
  .noc-diag .diag-signal{max-width:none;flex:1}
  .noc-diag .diag-status{order:5;width:100%}
  .noc-diag .diag-detail{grid-template-columns:1fr 1fr}
  .noc-diag .diag-detail>div:last-child{grid-column:1/-1}
}
@media(max-width:740px){
  .noc-diag .diag-detail{grid-template-columns:1fr}
  .noc-diag .diag-signal{flex-basis:70%}
}
`;
