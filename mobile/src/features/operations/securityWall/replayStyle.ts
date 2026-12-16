export const replayStyle = `
.sec-replay{height:100vh;height:100dvh;min-height:57rem;display:flex;flex-direction:column;color:var(--white);background:var(--bg);font-size:1rem}
.sec-replay.r-full{position:fixed;inset:0;z-index:99;overflow:auto}
.sec-replay .r-header,.sec-replay .r-brand,.sec-replay .r-tools,.sec-replay .r-btn,.sec-replay .r-transport,.sec-replay .r-cluster,.sec-replay .r-toolbar,.sec-replay .r-panelhead,.sec-replay .r-event,.sec-replay .r-kicker,.sec-replay .r-coverage,.sec-replay .r-pill,.sec-replay .r-toggle,.sec-replay .r-now,.sec-replay h2,.sec-replay .r-labels>div{display:flex;align-items:center;gap:.64rem}
.sec-replay .r-header{height:4.85rem;flex:none;justify-content:space-between;background:#101418;padding:0 1.24rem;border-bottom:1px solid var(--line)}
.sec-replay .r-brand{gap:1.1rem}.sec-replay .r-brand>div{padding-left:1rem;border-left:1px solid #404750}
.sec-replay .r-brand img{width:8.85rem}.sec-replay .r-brand b{font-size:1.23rem}
.sec-replay .r-btn,.sec-replay .r-toggle{border:1px solid #36424b;border-radius:.53rem;background:#1c232a;white-space:nowrap;font-size:.95rem;min-height:2.7rem;color:#dfebf2;padding:.5rem .9rem;font-weight:600;justify-content:center}
.sec-replay .r-btn:hover,.sec-replay .r-event:hover{background:#283640}
.sec-replay .r-btn .ico,.sec-replay .r-labels .ico,.sec-replay h2 .ico{display:inline-flex;align-items:center;justify-content:center;height:1.22rem;width:1.22rem}
.sec-replay .ico svg{width:100%;height:100%}
.sec-replay .r-icon{width:2.7rem;padding:0}.sec-replay .r-pill{color:#b5d8ff;font-size:.91rem;font-weight:620;justify-content:center}
.sec-replay .r-date{text-align:center}.sec-replay .r-date small{margin-top:.2rem}
.sec-replay .r-content{display:grid;min-height:0;flex:1;grid-template-rows:25.3rem minmax(0,1fr);gap:.88rem;padding:1rem 1.15rem}
.sec-replay .r-card{display:flex;flex-direction:column;background:var(--surface);border-radius:.76rem;border:1px solid var(--line);min-width:0;min-height:0;overflow:hidden}
.sec-replay .r-editor{padding:0 1.25rem;background:linear-gradient(135deg,#191f25,#11161b 82%)}
.sec-replay h2{font-size:1.17rem;white-space:nowrap}.sec-replay h2 .ico{color:#a5b8c9}
.sec-replay .r-toolbar{height:4.2rem;gap:1.1rem}.sec-replay .r-toggle{margin-left:auto;background:#0f1419;border-color:#303a43;padding:.18rem;gap:.1rem;min-height:0}
.sec-replay .r-toggle button{padding:.43rem .86rem;border-radius:.34rem;color:#a6b6c4;font-weight:590;font-size:.9rem}
.sec-replay .r-toggle button[aria-pressed=true]{background:#2b3844;color:white;box-shadow:0 1px 3px #0004}
.sec-replay .r-time{flex:1;display:grid;grid-template-columns:11.3rem 1fr;min-height:0;margin:.55rem .6rem 2.6rem .08rem}
.sec-replay .r-labels,.sec-replay .r-graph{display:grid;grid-template-rows:repeat(4,1fr);min-height:0;position:relative}
.sec-replay .r-labels>div{font-size:.93rem;color:#dde7ef;border-bottom:1px solid #2b343c}
.sec-replay .r-lane{position:relative;border-bottom:1px solid #313943;min-height:0;display:flex;align-items:center}
.sec-replay .r-lane>span{font-size:.85rem;color:#b5bec9;margin-left:.74rem}
.sec-replay .r-lane svg{width:100%;height:100%;position:absolute;inset:0;display:block}
.sec-replay .r-graph{background:repeating-linear-gradient(to right,#32404a 0,#32404a 1px,transparent 1px,transparent calc(100% / 12))}
.sec-replay .r-shade{background:#080e1661;position:absolute;top:0;bottom:0;right:0}
.sec-replay .r-needle{width:2px;position:absolute;top:-.3rem;bottom:-.2rem;background:#e0efff;box-shadow:0 0 .68rem #83b7ff6b}
.sec-replay .r-needle:before,.sec-replay .r-needle:after{content:"";position:absolute;left:1px;transform:translate(-50%,-50%);width:.76rem;height:.76rem;border-radius:50%;background:#e0efff;box-shadow:0 0 0 .21rem #a9d6ff38}
.sec-replay .r-needle:after{bottom:-.56rem;width:.5rem;height:.5rem}
.sec-replay .r-times{position:absolute;top:calc(100% + .7rem);left:-1rem;right:-1rem;display:flex;justify-content:space-between;color:var(--muted);font-size:.83rem}
.sec-replay .r-scrub{display:block;width:calc(100% + 16px);height:100%;position:absolute;left:-8px;top:0;cursor:ew-resize;opacity:0;touch-action:pan-y;margin:0}
.sec-replay .r-graph:focus-within{outline:2px solid var(--blue);outline-offset:.3rem}
.sec-replay .r-transport{height:4.6rem;border-top:1px solid #303842;justify-content:space-between;display:grid;grid-template-columns:1fr auto 1fr}
.sec-replay .r-now{gap:.85rem}.sec-replay .r-now b{font-size:1.72rem;letter-spacing:-.035em;line-height:1.22}
.sec-replay .r-progress{justify-self:end;font-size:.91rem}
.sec-replay .r-play{background:#89deb9;color:#101a16;border-color:#89deb9;min-width:7rem}.sec-replay .r-play:hover{background:#a1f2ce}.sec-replay .r-speed{min-width:3.1rem}
.sec-replay .r-lower{min-height:0;display:grid;grid-template-columns:minmax(0,1.22fr) minmax(0,1.11fr) minmax(0,.95fr);gap:.88rem}
.sec-replay .r-panelhead{height:4.15rem;flex:none;padding:0 1.14rem;justify-content:space-between;border-bottom:1px solid var(--line)}
.sec-replay .r-panelhead .r-btn{padding:.33rem .66rem;min-height:2.2rem;font-size:.86rem}
.sec-replay .r-panelhead .r-toggle button{font-size:.82rem;padding:.31rem .65rem}
.sec-replay .r-scroll,.sec-replay .r-detail{overflow:auto;min-height:0;scrollbar-color:#38444f transparent;scrollbar-width:thin;overscroll-behavior:contain}
.sec-replay .r-event{width:100%;border-bottom:1px solid var(--line2);padding:.78rem 1rem;text-align:left;gap:.78rem}
.sec-replay .r-event[aria-current]{background:linear-gradient(90deg,#253549,#1a222c);box-shadow:inset .2rem 0 0 var(--blue)}
.sec-replay .r-event time{margin-left:auto;color:#afbed0;font-size:.88rem}
.sec-replay .r-ind{display:inline-block;width:.52rem;height:.52rem;border-radius:50%;background:currentColor;flex-shrink:0}
.sec-replay .r-desc{min-width:0}.sec-replay .r-desc b{font-size:.99rem;font-weight:610}.sec-replay .r-desc small{margin-top:.12rem;font-size:.81rem}
.sec-replay .r-detail,.sec-replay .r-card>p,.sec-replay .r-scroll>p{padding:1.15rem 1.22rem}
.sec-replay .r-kicker{font-weight:600;font-size:.89rem}.sec-replay h3{font-size:1.5rem;margin:.6rem 0 0;line-height:1.24}
.sec-replay .r-detail>b{font-size:1.27rem}
.sec-replay p{font-size:1rem;color:#c4ced8;line-height:1.46;margin:.58rem 0 .86rem}
.sec-replay dl,.sec-replay .r-results{margin:.64rem 0 1rem;border-top:1px solid var(--line)}
.sec-replay dl>div,.sec-replay .r-results>div{display:flex;justify-content:space-between;align-items:center;gap:.48rem;font-size:.95rem;padding:.54rem .08rem;border-bottom:1px solid var(--line);color:#b3c0cb}
.sec-replay dd,.sec-replay .r-results b{margin:0;color:#eff3f7;font-size:.98rem;font-weight:620}
.sec-replay .r-coverage{font-size:.86rem;border-radius:.48rem;padding:.55rem;background:#1c242d;color:#c7d7e6}
.sec-replay .r-focus{width:100%;justify-content:center}.sec-replay .r-scroll>.r-btn{margin:1rem}
.sec-replay .r-detailsheet{padding:1.2rem 1.5rem}.sec-replay .r-detailsheet .r-panelhead{padding:0}.sec-replay .r-detailsheet p{margin-top:1rem}
@media(min-width:1151px) and (max-height:820px){.sec-replay .r-content{grid-template-rows:23.2rem minmax(0,1fr)}.sec-replay .r-detail{padding:.86rem 1rem}.sec-replay .r-panelhead{height:3.55rem}}
@media(max-width:1150px),(max-aspect-ratio:5/4){
 .sec-replay{height:auto;min-height:100dvh}.sec-replay .r-content{grid-template-rows:25rem 1fr}
 .sec-replay .r-lower{grid-template-columns:1fr 1fr;grid-template-rows:32rem auto}.sec-replay .r-outcome{grid-column:1/-1}.sec-replay .r-transport{display:flex}.sec-replay .r-header{height:5rem}
 .sec-replay .r-brand img{width:7rem}.sec-replay .r-header .r-brand>div{padding-left:.62rem}.sec-replay .r-brand{gap:.67rem}.sec-replay .r-progress{font-size:.78rem}.sec-replay .r-time{grid-template-columns:10.8rem 1fr}
}
@media(max-width:880px){.sec-replay .r-header .r-tools .r-icon,.sec-replay .r-now small{display:none}.sec-replay .r-header .r-tools .r-btn{font-size:.85rem;padding:.5rem .66rem}.sec-replay .r-panelhead .r-toggle button{padding:.26rem .41rem}}
@media(max-width:740px){
 .sec-replay .r-header{height:auto;display:grid;grid-template-columns:1fr auto;gap:.85rem .47rem;padding:1rem .83rem .7rem}
 .sec-replay .r-header .r-brand{grid-column:1}.sec-replay .r-brand b{font-size:1rem}.sec-replay .r-brand img{width:6.88rem}
 .sec-replay .r-tools{display:contents}.sec-replay .r-home{grid-column:2;grid-row:1}.sec-replay .r-tools .r-btn:first-child{grid-area:2/2}.sec-replay .r-date{text-align:left;grid-area:2/1}.sec-replay .r-pill{justify-content:start}
 .sec-replay .r-card .r-resolution,.sec-replay .r-progress{display:none}.sec-replay .r-toolbar{gap:.2rem;height:3.4rem}
 .sec-replay .r-content{display:flex;flex-direction:column;padding:.7rem;gap:.7rem}.sec-replay .r-editor{padding:0 .69rem;min-height:25.15rem}
 .sec-replay h2,.sec-replay .r-panelhead h2{font-size:.98rem;gap:.4rem}.sec-replay .r-toggle button{padding:.38rem .46rem;font-size:.81rem}
 .sec-replay .r-labels>div{font-size:.7rem}.sec-replay .r-labels .ico{display:none}.sec-replay .r-labels>div{gap:.21rem}
 .sec-replay .r-time{grid-template-columns:6rem minmax(0,1fr);height:12rem;flex:none;margin:.23rem .4rem 2rem 0}
 .sec-replay .r-times{font-size:.69rem}.sec-replay .r-times span:nth-child(even){display:none}
 .sec-replay .r-transport{height:7.3rem;flex-direction:column-reverse;justify-content:center;gap:.48rem}
 .sec-replay .r-now small{display:block}.sec-replay .r-now b{font-size:1.44rem}.sec-replay .r-cluster{gap:.49rem;justify-content:center;width:100%}
 .sec-replay .r-btn{font-size:.88rem;min-height:2.86rem}.sec-replay .r-icon{width:2.7rem}.sec-replay .r-play{min-width:5.65rem;padding:.4rem}
 .sec-replay .r-lower{display:flex;flex-direction:column;gap:.7rem}.sec-replay .r-scroll{max-height:22rem}
 .sec-replay .r-evidence{order:-1}.sec-replay .r-detail{padding:.8rem .96rem 1rem}.sec-replay .r-panelhead{padding:0 .88rem;height:3.45rem}
 .sec-replay .r-detail h3{font-size:1.2rem}.sec-replay p{font-size:.93rem}.sec-replay .r-panelhead .r-toggle button{font-size:.77rem}
 .sec-replay dl>div,.sec-replay .r-results>div{font-size:.9rem;padding:.44rem .03rem}
}
@media(max-width:379px){.sec-replay .r-brand img{width:5.25rem}.sec-replay h2 .ico{display:none}.sec-replay .r-header .r-btn .ico{display:none}.sec-replay .r-cluster{gap:.35rem}.sec-replay .r-toggle button{padding:.35rem}.sec-replay .r-header .r-brand b{font-size:.93rem}.sec-replay .r-panelhead{padding:0 .7rem}.sec-replay .r-header{padding:.75rem .62rem}.sec-replay .r-toolbar h2{font-size:.89rem}.sec-replay .r-panelhead .r-toggle button{font-size:.72rem}}
.sec-replay .r-focus+.r-focus{margin-top:.46rem}
.sec-replay .r-warning{color:var(--amber);font-size:.86rem}
`.replace(/(-?[0-9.]+)rem\b/g, "calc($1 * var(--u))");
