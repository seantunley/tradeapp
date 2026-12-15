// The approved wall scales in viewport units without changing Expo or other screens.
export const styles = `
.billing-noc{--u:clamp(13px,min(.938vw,1.667vh),42px);--bg:#0b0e11;--card:#14181d;--border:#2a333b;--rule:#283038;--text:#f2f6fa;--dim:#a6b3bf;--sub:#c6d1dc;--mint:#4cdead;--sky:#78baff;--gold:#ffbf66;--rose:#ff7883;--violet:#b09cff;--aqua:#66d6dc;--button:#1d242a;--gap:.82rem;--pad:1.08rem}
:where(.billing-noc) *{box-sizing:border-box}
.billing-noc{background:var(--bg);margin:0;-webkit-font-smoothing:antialiased}
.billing-noc,:where(.billing-noc) button,:where(.billing-noc) input{font:500 1rem/1.36 BillingSchibsted,system-ui,sans-serif;color:var(--text);font-variant-numeric:tabular-nums;letter-spacing:-.014em}
:where(.billing-noc) h1,:where(.billing-noc) h2,:where(.billing-noc) h3,:where(.billing-noc) p{margin:0}
:where(.billing-noc) button{cursor:pointer;text-align:left;border:0;background:transparent;padding:0;transition:background-color .14s ease,border-color .14s ease}
:where(.billing-noc) button:hover{background-color:#ffffff07}
:where(.billing-noc) button:focus-visible,:where(.billing-noc) input:focus-visible{outline:.14rem solid var(--sky);outline-offset:-.13rem;border-radius:.4rem;z-index:2}
:where(.billing-noc) b,:where(.billing-noc) strong,:where(.billing-noc) h1,:where(.billing-noc) h2,:where(.billing-noc) h3{font-weight:665;letter-spacing:-.026em}
:where(.billing-noc) small{display:block;font-size:.81rem;color:var(--dim);font-weight:500;line-height:1.35;letter-spacing:-.004em}
:where(.billing-noc) button:disabled{cursor:default}
:where(.billing-noc) svg{display:block;flex:none}
:where(.billing-noc) .ico{width:1.1rem;height:1.1rem;vertical-align:middle;color:inherit;flex-shrink:0}
:where(.billing-noc) .mint{color:var(--mint)}
:where(.billing-noc) .sky{color:var(--sky)}
:where(.billing-noc) .gold{color:var(--gold)}
:where(.billing-noc) .rose{color:var(--rose)}
:where(.billing-noc) .violet{color:var(--violet)}
:where(.billing-noc) .aqua{color:var(--aqua)}
:where(.billing-noc) .dim{color:var(--dim)}
:where(.billing-noc) .text{color:var(--text)}
:where(.billing-noc) [hidden]{display:none!important}
:where(.billing-noc) .flex,:where(.billing-noc) header,:where(.billing-noc) .brand,:where(.billing-noc) .status,:where(.billing-noc) .tools,:where(.billing-noc) .picker,:where(.billing-noc) .datepick small,:where(.billing-noc) .mlabel,:where(.billing-noc) .ksub,:where(.billing-noc) .mval,:where(.billing-noc) .ph,:where(.billing-noc) h2,:where(.billing-noc) .tag,:where(.billing-noc) .seg,:where(.billing-noc) .caption,:where(.billing-noc) .legend,:where(.billing-noc) .ind,:where(.billing-noc) .rrow,:where(.billing-noc) .monitor,:where(.billing-noc) .dtop,:where(.billing-noc) .mini,:where(.billing-noc) .entry,:where(.billing-noc) .actions,:where(.billing-noc) .hint,:where(.billing-noc) .line,:where(.billing-noc) .agebar,:where(.billing-noc) .network,:where(.billing-noc) .dataLabel,:where(.billing-noc) .statline,:where(.billing-noc) .lead,:where(.billing-noc) .subbar,:where(.billing-noc) .search,:where(.billing-noc) .headrow{display:flex;align-items:center}
:where(.billing-noc) #wall{height:100vh;height:100dvh;min-height:58.5rem;display:grid;grid-template-rows:4.87rem minmax(0,1fr)}
:where(.billing-noc) header{padding:0 1.17rem;gap:.75rem;justify-content:space-between;background:#101418;border-bottom:1px solid var(--border);z-index:5;position:relative}
:where(.billing-noc) .brand{gap:1.06rem}
:where(.billing-noc) .brand img{display:block;width:8.85rem}
:where(.billing-noc) .brand i{height:2.18rem;width:1px;background:#434c54}
:where(.billing-noc) h1{font-size:1.29rem;letter-spacing:-.035em;white-space:nowrap}
:where(.billing-noc) .brand small{font-size:.79rem;margin-top:.08rem}
:where(.billing-noc) .status{gap:.76rem;padding:.36rem .64rem;border-radius:.55rem}
:where(.billing-noc) .status b{font-size:1.2rem;line-height:1.2}
:where(.billing-noc) .status small{color:var(--sub);font-size:.84rem;margin-top:.15rem}
:where(.billing-noc) .halo{display:grid;place-items:center;border-radius:50%;width:2.7rem;height:2.7rem;background:color-mix(in srgb,currentColor 10%, transparent);flex:none}
:where(.billing-noc) .halo .ico{width:1.48rem;height:1.48rem}
:where(.billing-noc) .tools{gap:.51rem}
:where(.billing-noc) .dropdown{position:relative}
:where(.billing-noc) .picker,:where(.billing-noc) .square,:where(.billing-noc) .mini,:where(.billing-noc) .btn,:where(.billing-noc) .seg,:where(.billing-noc) .search{background:var(--button);border:1px solid #34404a;border-radius:.46rem;color:#dae4ed}
:where(.billing-noc) .picker{padding:.3rem .7rem;gap:.75rem;min-height:3.2rem}
:where(.billing-noc) .picker strong{font-size:.92rem;line-height:1.22;display:block;margin-top:.05rem}
:where(.billing-noc) .picker small{font-size:.73rem}
:where(.billing-noc) .picker>span{min-width:8.3rem}
:where(.billing-noc) .picker>.ico:last-child,:where(.billing-noc) .datepick .ico{width:.85rem;color:var(--dim)}
:where(.billing-noc) .picker:hover,:where(.billing-noc) .square:hover,:where(.billing-noc) .mini:hover,:where(.billing-noc) .btn:hover,:where(.billing-noc) .seg button:hover,:where(.billing-noc) [aria-expanded=true]{background:#27323c;border-color:#536372}
:where(.billing-noc) .datepick{padding:.14rem .46rem;border-radius:.45rem;text-align:right}
:where(.billing-noc) .datepick #clock{font-size:1.37rem;letter-spacing:.01em;font-weight:660;line-height:1.4;white-space:nowrap}
:where(.billing-noc) .datepick #clock em{font-size:.7rem;color:var(--dim);font-style:normal;font-weight:500}
:where(.billing-noc) .datepick small{justify-content:flex-end;gap:.36rem;font-size:.77rem}
:where(.billing-noc) .square{width:2.43rem;height:2.43rem;display:grid;place-items:center;flex:none}
:where(.billing-noc) .square .ico{height:1.25rem;width:1.25rem}
:where(.billing-noc) main{min-height:0;display:grid;grid-template-rows:7.25rem minmax(0,1fr) 4.43rem;gap:var(--gap);padding:.92rem 1.17rem .92rem}
:where(.billing-noc) #kpis,:where(.billing-noc) footer,:where(.billing-noc) .panel{border:1px solid var(--border);border-radius:.79rem;min-width:0;background:var(--card);overflow:hidden}
:where(.billing-noc) #kpis,:where(.billing-noc) footer{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));background:linear-gradient(105deg,#191f24 0%,#151a1e 58%,#12171b 100%)}
:where(.billing-noc) .metric,:where(.billing-noc) .monitor{position:relative;min-width:0}
:where(.billing-noc) .metric+.metric:before,:where(.billing-noc) .monitor+.monitor:before{content:"";position:absolute;top:16%;bottom:16%;left:0;width:1px;background:#323c45}
:where(.billing-noc) .metric{display:flex;flex-direction:column;justify-content:center;gap:.24rem;padding:0 1.04rem;overflow:hidden}
:where(.billing-noc) .metric:hover,:where(.billing-noc) .monitor:hover,:where(.billing-noc) .rrow:hover,:where(.billing-noc) .entry:hover,:where(.billing-noc) .statline:hover,:where(.billing-noc) .line:hover,:where(.billing-noc) .node:hover{background:#27303980}
:where(.billing-noc) .mlabel{font-size:.94rem;color:var(--sub);gap:.48rem;font-weight:575;white-space:nowrap}
:where(.billing-noc) .mlabel .ico,:where(.billing-noc) .ph h2>.ico,:where(.billing-noc) .monitor>.ico{color:#a7bccc}
:where(.billing-noc) .mval{width:100%;gap:.34rem;justify-content:space-between}
:where(.billing-noc) .mval strong{font-size:1.94rem;letter-spacing:-.059em;line-height:1.18;white-space:nowrap;font-weight:690}
:where(.billing-noc) .mval .curr{font-size:.82em;margin-right:.12em;color:inherit}
:where(.billing-noc) .spark{max-width:4.5rem;min-width:2.6rem;width:31%;height:1.84rem;flex-shrink:1}
:where(.billing-noc) .ksub{gap:.35rem;white-space:nowrap;font-size:.82rem;color:var(--dim)}
:where(.billing-noc) .ksub>span:first-child{font-weight:620}
:where(.billing-noc) #panels{display:grid;grid-template-columns:minmax(0,1.24fr) minmax(0,1.015fr) minmax(0,1fr);grid-template-rows:1fr 1fr;gap:var(--gap);min-height:0}
:where(.billing-noc) .panel{display:flex;flex-direction:column}
:where(.billing-noc) .ph{min-height:3.25rem;gap:.72rem;padding:0 var(--pad);border-bottom:1px solid var(--border);flex-shrink:0}
:where(.billing-noc) .ph h2{font-size:1.13rem;font-weight:665;gap:.62rem;line-height:1.2;white-space:nowrap}
:where(.billing-noc) .ph h2>.ico{width:1.16rem;height:1.16rem}
:where(.billing-noc) .ph small{white-space:nowrap;font-size:.8rem}
:where(.billing-noc) .ph .end{margin-left:auto;display:flex;align-items:center;gap:.48rem}
:where(.billing-noc) .mini{font-size:.82rem;line-height:1.18;min-height:1.85rem;gap:.35rem;padding:0 .69rem;white-space:nowrap;border-radius:.38rem;font-weight:580}
:where(.billing-noc) .mini .ico{width:1rem}
:where(.billing-noc) .seg{padding:.16rem;gap:.12rem;background:#101418;flex-shrink:0;border-color:#303941;border-radius:.46rem}
:where(.billing-noc) .seg button{font-size:.8rem;color:var(--dim);font-weight:580;line-height:1.22;padding:.3rem .57rem;border-radius:.31rem;white-space:nowrap}
:where(.billing-noc) .seg button[aria-pressed=true]{background:#304052;color:#edf5ff;box-shadow:inset 0 0 0 1px #405267}
:where(.billing-noc) .body{flex:1;display:flex;flex-direction:column;min-height:0}
:where(.billing-noc) .pad{padding:0 var(--pad)}
:where(.billing-noc) .caption{justify-content:space-between;gap:.55rem;font-size:.83rem;color:var(--dim);min-height:2.5rem;white-space:nowrap}
:where(.billing-noc) .legend,:where(.billing-noc) .ind{gap:.4rem}
:where(.billing-noc) .legend{gap:1.05rem}
:where(.billing-noc) .ind{font-size:.86rem;color:var(--sub)}
:where(.billing-noc) .dot,:where(.billing-noc) .dash{width:.49rem;height:.49rem;border-radius:50%;background:currentColor;display:inline-block;flex-shrink:0}
:where(.billing-noc) .dash{width:.62rem;height:.62rem;border-radius:.15rem}
:where(.billing-noc) .plot{flex:1;position:relative;min-height:0;display:flex;margin:.29rem .04rem 0 .05rem}
:where(.billing-noc) .plot .axis{position:relative;width:3rem;font-size:.75rem;color:var(--dim)}
:where(.billing-noc) .axis span{position:absolute;right:.64rem;transform:translateY(-50%)}
:where(.billing-noc) .graph{flex:1;position:relative;display:flex;min-width:0}
:where(.billing-noc) .plot .graph,:where(.billing-noc) .plot .axis{margin-bottom:2rem}
:where(.billing-noc) .gridline{position:absolute;left:0;right:0;border-top:1px solid #2a343d;pointer-events:none}
:where(.billing-noc) .graph .point{position:relative;flex:1;display:flex;align-items:flex-end;justify-content:center;gap:6%;height:100%;isolation:isolate}
:where(.billing-noc) .graph .point:hover,:where(.billing-noc) .graph .point:focus-visible{background:#96caff0b}
:where(.billing-noc) .graph .bar{width:27%;max-width:2rem;border-radius:.22rem .22rem 0 0;display:block;background:currentColor;position:relative}
:where(.billing-noc) .graph .bar.sky{background:linear-gradient(#81c1ff,#508bc3)}
:where(.billing-noc) .graph .bar.mint{background:linear-gradient(#53e5b8,#25a67e)}
:where(.billing-noc) .graph .point:not(:last-child) .bar{opacity:.84}
:where(.billing-noc) .graph .point:hover .bar{opacity:1}
:where(.billing-noc) .point small{position:absolute;bottom:-1.48rem;font-size:.8rem;left:50%;transform:translateX(-50%);white-space:nowrap}
:where(.billing-noc) .point:last-child small{color:var(--text);font-weight:650}
:where(.billing-noc) .daily{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
:where(.billing-noc) .ringbody{flex:1;display:flex;gap:1.02rem;align-items:center;padding:.64rem var(--pad);min-height:0}
:where(.billing-noc) .ring{position:relative;display:grid;place-items:center;width:42%;max-width:12rem;aspect-ratio:1;flex-shrink:0;border-radius:50%}
:where(.billing-noc) .ring svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
:where(.billing-noc) .ring span{text-align:center}
:where(.billing-noc) .ring b{display:block;font-size:2.17rem;letter-spacing:-.067em;font-weight:700;line-height:1.22}
:where(.billing-noc) .ring small{font-size:.84rem}
:where(.billing-noc) .legendRows{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center}
:where(.billing-noc) .statline{justify-content:space-between;padding:.52rem .08rem;gap:.35rem;width:100%;border-bottom:1px solid var(--rule)}
:where(.billing-noc) .statline:last-child{border-bottom:0}
:where(.billing-noc) .statline>b{font-size:1.09rem}
:where(.billing-noc) .statline .ind{font-size:.93rem}
:where(.billing-noc) .subbar{border-top:1px solid var(--rule);justify-content:space-between;min-height:2.74rem;gap:.55rem;padding:0 var(--pad);font-size:.86rem;color:var(--dim);flex-shrink:0}
:where(.billing-noc) .subbar b{color:var(--text);font-size:.94rem}
:where(.billing-noc) .subbar .ico{width:1rem}
:where(.billing-noc) .panel .subbar button:hover{text-decoration:underline}
:where(.billing-noc) .queue{display:grid;grid-auto-rows:1fr}
:where(.billing-noc) .case{display:flex;align-items:center;gap:.68rem;width:100%;padding:0 1.02rem;min-width:0}
:where(.billing-noc) .case+.case{border-top:1px solid var(--rule)}
:where(.billing-noc) .case:hover{background:#232b33}
:where(.billing-noc) .case>span:nth-child(2){flex:1;min-width:0}
:where(.billing-noc) .case .halo{width:2.35rem;height:2.35rem;border-radius:.56rem}
:where(.billing-noc) .case .halo .ico{width:1.24rem;height:1.24rem}
:where(.billing-noc) .case b{font-size:.985rem;line-height:1.22;display:block}
:where(.billing-noc) .case small{margin-top:.18rem}
:where(.billing-noc) .case strong{font-size:1.03rem;text-align:right;white-space:nowrap}
:where(.billing-noc) .case>.ico{color:var(--dim);width:.92rem;transform:rotate(180deg)}
:where(.billing-noc) .clear{display:grid;place-content:center;justify-items:center;text-align:center;gap:.5rem;padding:1.2rem}
:where(.billing-noc) .clear .halo{margin-bottom:.3rem}
:where(.billing-noc) .clear p{color:var(--dim);max-width:24rem;font-size:.92rem}
:where(.billing-noc) .clear b{font-size:1.21rem}
:where(.billing-noc) .table{display:grid;grid-template-rows:1.94rem repeat(6,1fr)}
:where(.billing-noc) .rrow{display:grid;align-items:center;grid-template-columns:1.86fr .6fr 1fr 1.14fr;padding:0 var(--pad);gap:.57rem;border-top:1px solid var(--rule);font-size:.93rem}
:where(.billing-noc) .rrow>span:not(:first-child),:where(.billing-noc) .rrow>b{text-align:right}
:where(.billing-noc) .rrow .name{display:flex;align-items:center;gap:.58rem;white-space:nowrap;font-weight:580}
:where(.billing-noc) .name .ico{width:1.05rem;height:1.05rem;color:#adc1d0}
:where(.billing-noc) .rrow.label{color:var(--dim);font-size:.79rem;font-weight:500;border:0;background:#191f25}
:where(.billing-noc) .rrow b{font-size:.97rem;font-weight:615;white-space:nowrap}
:where(.billing-noc) .rail{height:.43rem;background:#29323b;border-radius:1rem;overflow:hidden;display:block}
:where(.billing-noc) .rail i{display:block;height:100%;background:currentColor;border-radius:1rem}
:where(.billing-noc) .network{position:relative;flex:1;min-height:0;justify-content:space-between;padding:.77rem var(--pad);background:radial-gradient(circle,#35404c72 .72px,transparent .85px) center / .91rem .91rem;isolation:isolate}
:where(.billing-noc) .connections{position:absolute;inset:0;z-index:-1;width:100%;height:100%;overflow:visible}
:where(.billing-noc) .node{padding:.61rem .74rem;border-radius:.55rem;border:1px solid #39434e;background:#1d252c;position:relative}
:where(.billing-noc) .node:hover{background:#26323c}
:where(.billing-noc) .node.hub{width:37%;padding:.8rem .5rem;text-align:center;border-color:#486d90;background:#1a2733;display:grid;justify-items:center;align-content:center;gap:.18rem}
:where(.billing-noc) .hub:hover{background:#213548}
:where(.billing-noc) .hub .ico{width:1.58rem;height:1.58rem;color:var(--sky)}
:where(.billing-noc) .hub b{font-size:1.72rem;line-height:1.18}
:where(.billing-noc) .node.hub small{color:#c7dbf0;line-height:1.25}
:where(.billing-noc) .routes{display:grid;grid-template-rows:repeat(3,minmax(0,1fr));gap:.44rem;width:43%;height:100%;max-height:16rem}
:where(.billing-noc) .routes .node{display:flex;align-items:center;justify-content:space-between;gap:.4rem;padding:.32rem .69rem;font-size:.9rem}
:where(.billing-noc) .routes b{color:inherit;font-size:1.03rem}
:where(.billing-noc) .node span{display:flex;align-items:center;gap:.45rem}
:where(.billing-noc) .node span strong{font-weight:560;letter-spacing:-.017em;color:var(--text)}
:where(.billing-noc) .node .dot{width:.4rem;height:.4rem}
:where(.billing-noc) .ageblock{display:flex;flex-direction:column;padding:0 var(--pad);flex:1;min-height:0}
:where(.billing-noc) .agebar{border-radius:.25rem;gap:.18rem;height:.68rem;overflow:hidden;margin:.1rem 0 .68rem;flex-shrink:0}
:where(.billing-noc) .agebar button{background:currentColor;height:100%;min-width:.14rem}
:where(.billing-noc) .agebar button:hover{filter:brightness(1.24)}
:where(.billing-noc) .agegrid{flex:1;display:grid;grid-auto-rows:1fr}
:where(.billing-noc) .agegrid .statline{display:grid;grid-template-columns:1.25fr .74fr 1fr;gap:.55rem;font-size:.92rem;border-top:1px solid var(--rule);border-bottom:0;padding:.08rem 0}
:where(.billing-noc) .agegrid .statline small{text-align:right}
:where(.billing-noc) .agegrid .statline b{text-align:right;font-size:.96rem;white-space:nowrap}
:where(.billing-noc) .agegrid .ind{white-space:nowrap}
:where(.billing-noc) .agegrid.payers .statline{grid-template-columns:1.5fr .7fr .8fr}
:where(.billing-noc) .payers .ind{min-width:0;overflow:hidden;font-size:.86rem}
:where(.billing-noc) .payers .ind>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
:where(.billing-noc) footer{grid-template-columns:repeat(7,minmax(0,1fr));background:#14191d}
:where(.billing-noc) .monitor{gap:.75rem;padding:0 .93rem}
:where(.billing-noc) .monitor>.ico{height:1.26rem;width:1.26rem;flex-shrink:0}
:where(.billing-noc) .monitor b{font-size:.93rem;font-weight:620;white-space:nowrap}
:where(.billing-noc) .monitor small{white-space:nowrap;font-size:.81rem}
:where(.billing-noc) .monitor.redIcon>.ico{color:inherit}
:where(.billing-noc) #drawer{background:#13191e;color:var(--text);margin:0 0 0 auto;padding:0;width:min(34rem,100vw);height:100vh;height:100dvh;max-height:100dvh;max-width:100vw;border:0;border-left:1px solid #36414a;box-shadow:-1.2rem 0 4rem #0005}
:where(.billing-noc) #drawer::backdrop{background:#06090daa;backdrop-filter:blur(2.4px)}
.billing-noc:has(dialog[open]){overflow:hidden}
:where(.billing-noc) #inside{height:100%;display:flex;flex-direction:column}
:where(.billing-noc) .dtop{padding:1.22rem var(--pad);gap:.84rem;background:#161d23;border-bottom:1px solid var(--border)}
:where(.billing-noc) .dtop h2{font-size:1.31rem;line-height:1.25;margin-top:.14rem;overflow-wrap:anywhere}
:where(.billing-noc) .dtop small{font-size:.81rem}
:where(.billing-noc) .dtop #close{margin-left:auto}
:where(.billing-noc) .scroll{min-height:0;overflow-y:auto;overscroll-behavior:contain;flex:1;padding:1.3rem var(--pad) 1.7rem;scrollbar-color:#45505b #14191e}
:where(.billing-noc) .scroll>.clear{margin:2rem auto}
:where(.billing-noc) .scroll p{font-size:.95rem;color:var(--sub);margin:0 0 1rem;line-height:1.5}
:where(.billing-noc) .scroll h3{font-size:1.05rem;margin:1.22rem 0 .6rem}
:where(.billing-noc) .amount{display:grid;gap:.22rem;margin-bottom:1.26rem}
:where(.billing-noc) .amount small{font-size:.91rem}
:where(.billing-noc) .amount strong{font-size:2.25rem;letter-spacing:-.045em;line-height:1.22}
:where(.billing-noc) .tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));border:1px solid #2f3940;background:#1a2229;border-radius:.64rem;margin-bottom:1rem}
:where(.billing-noc) .tiles>div{min-width:0;padding:.85rem .7rem;display:flex;flex-direction:column;justify-content:space-between;gap:.25rem}
:where(.billing-noc) .tiles>div+div{border-left:1px solid #2f3940}
:where(.billing-noc) .tiles strong{font-size:1.13rem;line-height:1.25;letter-spacing:-.035em}
:where(.billing-noc) .hint{gap:.71rem;align-items:flex-start;padding:.92rem;border-radius:.53rem;margin:.85rem 0 1.05rem;background:color-mix(in srgb,currentColor 7%,transparent);border:1px solid color-mix(in srgb,currentColor 21%,transparent)}
:where(.billing-noc) .hint .ico{margin-top:.14rem}
:where(.billing-noc) .hint span{color:#d2dfe9;font-size:.92rem;line-height:1.51}
:where(.billing-noc) .block,:where(.billing-noc) .cases{margin-bottom:1.17rem}
:where(.billing-noc) .block h3{padding-bottom:.66rem;border-bottom:1px solid #33414a;margin-bottom:0}
:where(.billing-noc) .line{padding:.68rem 0;width:100%;justify-content:space-between;gap:.94rem;border-bottom:1px solid var(--rule);font-size:.94rem}
:where(.billing-noc) .line>span{color:var(--sub)}
:where(.billing-noc) .line b{max-width:56%;text-align:right;display:flex;align-items:center;gap:.35rem}
:where(.billing-noc) .line .ico,:where(.billing-noc) .entry>.ico{transform:rotate(180deg);color:var(--dim);width:.9rem;height:.9rem}
:where(.billing-noc) div.line:hover{background:none}
:where(.billing-noc) .entry{width:100%;gap:.68rem;min-height:4.18rem;padding:.69rem .2rem;border-bottom:1px solid var(--border)}
:where(.billing-noc) .entry+div:not(.entry){margin-top:.86rem}
:where(.billing-noc) .entry>span:not(.halo){flex:1}
:where(.billing-noc) .entry b,:where(.billing-noc) .entry strong{font-size:1rem;display:block}
:where(.billing-noc) .entry small{margin-top:.15rem}
:where(.billing-noc) .entry .halo{width:2.26rem;height:2.26rem;border-radius:.56rem}
:where(.billing-noc) .entry .halo .ico{width:1.19rem;height:1.19rem}
:where(.billing-noc) .entry.inv>span:nth-child(2){text-align:right;flex:0 0 auto;white-space:nowrap}
:where(.billing-noc) .cases .case{padding:.9rem 0}
:where(.billing-noc) .search{gap:.54rem;padding:0 .81rem;color:#acbfcc;background:#10161b}
:where(.billing-noc) .search input{background:none;flex:1;min-width:0;max-width:100%;border:none;outline:none;padding:.68rem 0;font-size:1rem}
:where(.billing-noc) .search:focus-within{border-color:var(--sky)}
:where(.billing-noc) .actions{margin:.63rem 0 .9rem;justify-content:space-between}
:where(.billing-noc) .btn{display:inline-flex;align-items:center;justify-content:center;gap:.53rem;font-size:.9rem;min-height:2.45rem;white-space:nowrap;padding:.5rem .9rem;font-weight:620}
:where(.billing-noc) .btn:disabled{opacity:.55}
:where(.billing-noc) .btn.accent{background:#243c4f;color:#baddff}
:where(.billing-noc) .listTop,:where(.billing-noc) .panelFoot{display:flex;align-items:center;gap:.51rem;font-size:.85rem;color:var(--dim);padding:.51rem 0}
:where(.billing-noc) .listTop{justify-content:space-between;border-bottom:1px solid #41515c;font-weight:630}
:where(.billing-noc) .nothing{text-align:center;padding:2.6rem 0}
:where(.billing-noc) .panelFoot{padding:.85rem var(--pad);border-top:1px solid #2d3741;font-size:.8rem}
:where(.billing-noc) .follow-up{margin:0 0 1rem;padding:.95rem 1rem;background:#19232d;border-radius:.64rem;border:1px solid #334658;overflow-wrap:anywhere}
:where(.billing-noc) .follow-up p{margin-top:.55rem;line-height:1.5;color:#d2dfe9}
:where(.billing-noc) .follow-up strong{color:#8ecbff;display:block}
:where(.billing-noc) .panelFoot{justify-content:space-between;flex-wrap:wrap}
:where(.billing-noc) .panelFoot .ico{width:1rem}
@media(min-width:1161px){
.billing-noc{--u:clamp(11.84px,min(.938vw,1.667vh),42px)}
}
@media(max-width:1160px){
.billing-noc{--u:14px;--pad:1rem}
:where(.billing-noc) #wall{height:auto;min-height:100dvh;grid-template-rows:auto 1fr}
:where(.billing-noc) main{grid-template-rows:auto auto auto;padding:var(--gap)}
:where(.billing-noc) header{padding:.78rem;flex-wrap:wrap;row-gap:.61rem}
:where(.billing-noc) .status{order:3;justify-content:center;width:100%;border-top:1px solid var(--border);padding:.65rem 0 0}
:where(.billing-noc) .status b{font-size:1.08rem}
:where(.billing-noc) .status .halo{width:2.2rem;height:2.2rem}
:where(.billing-noc) .status small{display:inline;margin-left:.75rem}
:where(.billing-noc) #kpis{grid-template-columns:repeat(3,minmax(0,1fr))}
:where(.billing-noc) .metric{min-height:6.78rem}
:where(.billing-noc) .metric:nth-child(3n+1):before{display:none}
:where(.billing-noc) .metric:nth-child(n+4){border-top:1px solid var(--rule)}
:where(.billing-noc) #panels{grid-template-columns:repeat(2,minmax(0,1fr));grid-auto-rows:22rem;grid-template-rows:none}
:where(.billing-noc) footer{grid-template-columns:repeat(4,minmax(0,1fr))}
:where(.billing-noc) .monitor{min-height:4.6rem}
:where(.billing-noc) .monitor:nth-child(4n+1):before{display:none}
:where(.billing-noc) .monitor:nth-child(n+5){border-top:1px solid var(--rule)}
:where(.billing-noc) .ph h2{font-size:1.08rem}
:where(.billing-noc) .seg button{padding:.44rem .47rem}
:where(.billing-noc) .mini{min-height:2.32rem}
:where(.billing-noc) .ph{min-height:3.57rem}
:where(.billing-noc) .square{width:2.9rem;height:2.9rem}
:where(.billing-noc) .brand{gap:.76rem}
}
@media(max-width:829px){
:where(.billing-noc) .brand{justify-content:center;width:100%}
:where(.billing-noc) .tools{width:100%;justify-content:center;position:relative}
:where(.billing-noc) .status small{display:block;margin:.15rem 0 0}
:where(.billing-noc) .status{justify-content:flex-start}
:where(.billing-noc) .status .halo{margin-left:.36rem}
:where(.billing-noc) #panels{grid-template-columns:minmax(0,1fr);grid-auto-rows:23rem}
:where(.billing-noc) #kpis,:where(.billing-noc) footer{grid-template-columns:repeat(2,minmax(0,1fr))}
:where(.billing-noc) .metric:nth-child(n+3),:where(.billing-noc) .monitor:nth-child(n+3){border-top:1px solid var(--rule)}
:where(.billing-noc) .metric:nth-child(2n+1):before,:where(.billing-noc) .monitor:nth-child(2n+1):before{display:none}
:where(.billing-noc) .metric:nth-child(2n):before{display:block}
:where(.billing-noc) .metric{padding:0 .83rem}
:where(.billing-noc) .mval strong{font-size:1.72rem}
:where(.billing-noc) .mlabel{font-size:.91rem}
:where(.billing-noc) .ksub{font-size:.79rem}
}
@media(max-width:550px){
.billing-noc{--pad:.88rem;--gap:.66rem;--u:14px}
:where(.billing-noc) header{padding:.84rem .74rem .68rem}
:where(.billing-noc) .tools{gap:.54rem;justify-content:space-between}
:where(.billing-noc) .tools .dropdown{position:static}
:where(.billing-noc) .brand{justify-content:flex-start}
:where(.billing-noc) .brand img{width:8.32rem}
:where(.billing-noc) .brand small{display:none}
:where(.billing-noc) .brand i{height:1.66rem}
:where(.billing-noc) .brand h1{font-size:1.23rem}
:where(.billing-noc) .picker{padding:.41rem .62rem;gap:.42rem}
:where(.billing-noc) .picker>span{min-width:unset}
:where(.billing-noc) .picker>.ico:first-child{display:none}
:where(.billing-noc) .picker strong{font-size:.88rem}
:where(.billing-noc) .datepick{padding:0 .1rem}
:where(.billing-noc) .datepick #clock{font-size:1.07rem}
:where(.billing-noc) .datepick small{font-size:.74rem}
:where(.billing-noc) .datepick em{display:none}
:where(.billing-noc) .status .halo{margin:0}
:where(.billing-noc) .metric{min-height:6.05rem;padding:0 .7rem}
:where(.billing-noc) .mval strong{font-size:1.58rem}
:where(.billing-noc) .spark{min-width:1.86rem;width:25%;height:1.35rem}
:where(.billing-noc) .ksub{font-size:.77rem}
:where(.billing-noc) .tiles>div{padding:.76rem .55rem}
:where(.billing-noc) .tiles strong{font-size:1.03rem}
:where(.billing-noc) .monitor{gap:.63rem;padding:0 .73rem}
:where(.billing-noc) .ph h2{font-size:1.04rem;gap:.48rem}
:where(.billing-noc) .ph{gap:.44rem}
:where(.billing-noc) .ph small{font-size:.79rem}
:where(.billing-noc) .alert .case{padding:0 .84rem}
:where(.billing-noc) .entry.inv{gap:.5rem}
:where(.billing-noc) .entry.inv small{font-size:.78rem}
:where(.billing-noc) .search input{font-size:16px}
:where(.billing-noc) .seg button{font-size:.78rem;padding:.5rem .44rem}
}
@media(max-width:409px){
.billing-noc{--u:13px;--pad:.74rem;--gap:.55rem}
:where(.billing-noc) .metric{padding:0 .66rem}
:where(.billing-noc) .ph h2>.ico{display:none}
:where(.billing-noc) .mlabel{font-size:.88rem}
:where(.billing-noc) .ksub{font-size:.76rem}
:where(.billing-noc) .case{padding:0 .74rem}
:where(.billing-noc) .tiles strong{font-size:.98rem}
}
@media(max-width:359px){
.billing-noc{--u:12px}
:where(.billing-noc) .spark{display:none}
:where(.billing-noc) .tools .square{width:2.56rem}
:where(.billing-noc) .seg button{padding:.42rem .35rem}
:where(.billing-noc) .ph{gap:.29rem}
:where(.billing-noc) .ph h2{font-size:.99rem}
}
@media(prefers-reduced-motion:reduce){
:where(.billing-noc) *,:where(.billing-noc) *:before,:where(.billing-noc) *:after{animation:none!important;transition:none!important}
}

@media (min-width:1161px) and (max-width:1650px){
:where(.billing-noc) .mlabel{font-size:max(.95rem,13px)}
:where(.billing-noc) .ksub,:where(.billing-noc) .caption,:where(.billing-noc) .subbar,:where(.billing-noc) .rrow.label,:where(.billing-noc) .point small,:where(.billing-noc) .picker small,:where(.billing-noc) .brand small,:where(.billing-noc) .monitor small,:where(.billing-noc) .status small,:where(.billing-noc) .datepick small,:where(.billing-noc) .ph small,:where(.billing-noc) .mini,:where(.billing-noc) .seg button,:where(.billing-noc) .legend .ind,:where(.billing-noc) .plot .axis,:where(.billing-noc) small{font-size:max(.84rem,12px)}
:where(.billing-noc) .plot .axis{width:3.28rem}
:where(.billing-noc) .rrow,:where(.billing-noc) .statline .ind,:where(.billing-noc) .rrow b,:where(.billing-noc) .monitor b,:where(.billing-noc) .routes .node,:where(.billing-noc) .subbar b,:where(.billing-noc) .case b,:where(.billing-noc) .agegrid .statline b,:where(.billing-noc) .picker strong{font-size:max(.97rem,13px)}
:where(.billing-noc) .case strong,:where(.billing-noc) .statline>b,:where(.billing-noc) .ph h2,:where(.billing-noc) .entry b,:where(.billing-noc) .entry strong,:where(.billing-noc) .line{font-size:max(1.05rem,14px)}
:where(.billing-noc) .ph h2{font-size:1.16rem}
:where(.billing-noc) #drawer{font-size:16px;width:min(38rem,100vw)}
:where(.billing-noc) .scroll p,:where(.billing-noc) .hint span,:where(.billing-noc) .scroll .line,:where(.billing-noc) .scroll .btn,:where(.billing-noc) .panelFoot,:where(.billing-noc) .listTop{font-size:14px}
:where(.billing-noc) .tiles strong{font-size:16px}
:where(.billing-noc) .amount small{font-size:14px}
:where(.billing-noc) .scroll h3{font-size:16px}
:where(.billing-noc) .entry small,:where(.billing-noc) .tiles small{font-size:13px}
}
@media(max-width:1160px){
:where(.billing-noc) .case small,:where(.billing-noc) .caption,:where(.billing-noc) .caption .ind,:where(.billing-noc) .monitor small,:where(.billing-noc) .subbar,:where(.billing-noc) .agegrid small,:where(.billing-noc) .kpis small,:where(.billing-noc) .ph small,:where(.billing-noc) .mini,:where(.billing-noc) .seg button,:where(.billing-noc) .picker small,:where(.billing-noc) .datepick small,:where(.billing-noc) .point small,:where(.billing-noc) .plot .axis{font-size:max(12px,.84rem)}
:where(.billing-noc) .mlabel,:where(.billing-noc) .monitor b,:where(.billing-noc) .statline .ind,:where(.billing-noc) .rrow:not(.label),:where(.billing-noc) .statline b{font-size:max(13px,.94rem)}
:where(.billing-noc) .plot .axis{width:3.4rem}
:where(.billing-noc) .entry>.ico{width:1rem}
:where(.billing-noc) .scroll p,:where(.billing-noc) .hint span,:where(.billing-noc) .line,:where(.billing-noc) .scroll h3,:where(.billing-noc) .scroll input,:where(.billing-noc) .entry b,:where(.billing-noc) .entry strong{font-size:14px}
:where(.billing-noc) .entry small,:where(.billing-noc) .panelFoot,:where(.billing-noc) .tiles small,:where(.billing-noc) .amount small{font-size:12px}
:where(.billing-noc) .case b{font-size:max(13px,1rem)}
}
@media(max-width:415px){
:where(.billing-noc) .mlabel{font-size:12px}
:where(.billing-noc) .rrow.label{font-size:12px}
:where(.billing-noc) .rrow:not(.label){font-size:12.25px}
:where(.billing-noc) .rrow{grid-template-columns:1.91fr .62fr .72fr 1.1fr;gap:.33rem}
:where(.billing-noc) .rrow .ico{display:none}
:where(.billing-noc) .ph h2{font-size:14px}
:where(.billing-noc) .plot .axis{width:3.4rem}
:where(.billing-noc) .seg button{padding:.43rem .41rem}
:where(.billing-noc) .ph small{display:none}
:where(.billing-noc) .monitor b,:where(.billing-noc) .agegrid .statline b{font-size:13px}
:where(.billing-noc) .case>.ico{display:none}
:where(.billing-noc) .agegrid .statline{grid-template-columns:1.2fr .83fr 1fr}
:where(.billing-noc) .case{gap:.54rem}
:where(.billing-noc) .case strong{font-size:13px}
:where(.billing-noc) .routes .node{padding:.32rem .53rem}
:where(.billing-noc) .caption{gap:.32rem}
}
@media(max-width:359px){
:where(.billing-noc) .ph h2{font-size:13px}
:where(.billing-noc) .seg button,:where(.billing-noc) .caption .ind,:where(.billing-noc) .caption,:where(.billing-noc) .subbar,:where(.billing-noc) .ph .mini,:where(.billing-noc) .monitor small,:where(.billing-noc) .agegrid small,:where(.billing-noc) .case small{font-size:11px}
:where(.billing-noc) .case .halo,:where(.billing-noc) .mlabel .ico,:where(.billing-noc) .monitor .ico{display:none}
:where(.billing-noc) .agegrid .statline b,:where(.billing-noc) .agegrid .ind{font-size:12px}
:where(.billing-noc) .rrow:not(.label){font-size:11.5px}
}

.billing-noc{height:100%;width:100%;min-height:0;overflow:auto;color-scheme:dark;scrollbar-color:#44535f #0b0e11}
.billing-noc .ico svg{height:100%;width:100%;display:block}
.billing-noc .ico{display:inline-flex}
.billing-noc .square:disabled{opacity:.45}
.billing-noc .period{position:relative}
.billing-noc .period>span{min-width:5rem}
.billing-noc .notice{position:absolute;left:1rem;bottom:.6rem}
.billing-noc .clock{white-space:nowrap}
@media(max-width:460px){.billing-noc .picker>.ico{display:none}.billing-noc .tools{gap:.25rem}.billing-noc .picker>span{min-width:0}.billing-noc .clock{font-size:.96rem}}
.billing-noc .period select{appearance:none;cursor:pointer;background:none;position:absolute;inset:0;opacity:0;width:100%;height:100%;font-size:16px}
.billing-noc .period:focus-within{outline:2px solid var(--sky)}
.billing-noc .wait{height:100%;display:grid;gap:1rem;justify-items:center;text-align:center;align-content:center;background:var(--bg);padding:1rem}
.billing-noc .clock{font-size:1.17rem;font-weight:650;min-width:6rem;text-align:right}
.billing-noc .clock em{font-size:.75rem;color:var(--dim);font-style:normal}
.billing-noc .clock small{font-size:.8rem}
.billing-noc .readout{display:flex;align-items:center;gap:.52rem}
.billing-noc .status{min-width:0}
.billing-noc .klabel{display:block}
.billing-noc .body.queue{overflow:auto}
.billing-noc .details .line{cursor:default}
.billing-noc .hint span{overflow-wrap:anywhere}
.billing-noc .entry span,.billing-noc .line span,.billing-noc .line b{min-width:0;overflow-wrap:anywhere}
.billing-noc .entry.inv>span:nth-child(2){flex:0 0 auto}
.billing-noc .entry.inv small{overflow-wrap:anywhere}
.billing-noc .scroll .btn{white-space:normal}
.billing-noc .dailyDot{position:absolute;background:var(--mint);width:.46rem;height:.46rem;border-radius:50%;transform:translateY(-50%)}
.billing-noc .subbar .rose{color:var(--rose)}
.billing-noc .ring .longNumber{font-size:1.92rem}
.billing-noc .mval strong{font-size:1.8rem}
.billing-noc .tag{gap:.4rem;font-size:.82rem}
.billing-noc .case strong{max-width:33%;white-space:normal}
.billing-noc .agegrid .statline{min-height:1.72rem}
.billing-noc .agegrid{overflow:auto}
.billing-noc .entry.inv .amount-col{flex:0 0 auto;text-align:right}
.billing-noc .case .ico{display:flex}
.billing-noc .case .halo{margin:0}
.billing-noc .table .label{min-height:1.7rem}
.billing-noc button.btn.accent{width:100%}
.billing-noc .hold-info{font-size:.86rem;color:var(--dim);margin:.6rem 0}
.billing-noc .square .ico{display:flex}
.billing-noc .brand{gap:.82rem}
.billing-noc .status small{line-height:1.25}
.billing-noc .daily{pointer-events:none}
.billing-noc .entry,.billing-noc .line,.billing-noc .case{overflow-wrap:anywhere}
@media(max-width:900px){.billing-noc .tools{gap:.43rem}.billing-noc .brand{gap:.65rem}}
@media(max-width:550px){.billing-noc .brand{width:auto}.billing-noc .clock em{display:none}.billing-noc .clock{min-width:auto;font-size:1.05rem}.billing-noc .picker{min-height:2.7rem}.billing-noc .square{height:2.7rem;width:2.7rem}.billing-noc .mval strong{font-size:1.47rem}.billing-noc .status small{font-size:12px}.billing-noc .readout{gap:.3rem}.billing-noc .status b{font-size:1.06rem}.billing-noc .picker strong{font-size:.89rem}}
@media(max-width:360px){.billing-noc .clock{display:none}.billing-noc .mval strong{font-size:1.34rem}}
`.replace(/(-?[0-9.]+)rem\b/g, "calc($1 * var(--u))");
