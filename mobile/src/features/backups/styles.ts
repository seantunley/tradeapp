// Scoped to the isolated console. Keep the admin shell and other walls unchanged.
export const styles = `
.backup-noc{color-scheme:dark;--base:#0d1013;--nav:#12161a;--bg:#181c21;--pane:#14181c;--hover:#20262c;--edge:#2b3239;--line:#303841;--fg:#f4f6f8;--muted:#a9b4c1;--dim:#929eac;--green:#88e9b0;--amber:#ffbf68;--blue:#89baff;--violet:#b9a3ff;--red:#ff8d97;--aqua:#72d3df;--gap:16px;--pad:clamp(18px,2.1vw,40px);--rad:14px;--color:var(--muted)}
.backup-noc *{box-sizing:border-box}
.backup-noc{background:var(--base);font:500 14px/1.42 BackupSchibsted,system-ui,sans-serif;letter-spacing:-.013em;color:var(--fg);margin:0;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased}
.backup-noc button,.backup-noc input,.backup-noc select{font:inherit;color:inherit;background:none;border:0;padding:0;letter-spacing:inherit}
.backup-noc button,.backup-noc select{cursor:pointer}
.backup-noc button{display:inline-flex;align-items:center;gap:8px;justify-content:center;text-align:left;transition:background .14s,color .14s,border-color .14s}
.backup-noc button:disabled{cursor:default;opacity:.5}
.backup-noc a{color:var(--green)}
.backup-noc button:focus-visible,.backup-noc select:focus-visible,.backup-noc input:focus-visible,.backup-noc summary:focus-visible,.backup-noc [tabindex]:focus-visible{outline:2px solid var(--green);outline-offset:2px}
.backup-noc input[type=search]::-webkit-search-cancel-button{display:none}
.backup-noc ::selection{color:#fff;background:#2d6053}
.backup-noc h1,.backup-noc h2,.backup-noc h3,.backup-noc p{margin:0}
.backup-noc h1{font-weight:750;font-size:30px;letter-spacing:-.046em;line-height:1.2}
.backup-noc h2{font-size:17px;letter-spacing:-.028em;line-height:1.32;font-weight:700}
.backup-noc h3{font-weight:670;font-size:16px;letter-spacing:-.022em}
.backup-noc strong,.backup-noc b{font-weight:680}
.backup-noc small,.backup-noc .small{font-size:12px;letter-spacing:0;color:var(--muted)}
.backup-noc p{color:var(--muted);line-height:1.54}
.backup-noc .muted{color:var(--muted)}
.backup-noc .dim{color:var(--dim)}
.backup-noc .boot{padding:40px}
.backup-noc .mono{font-family:ui-monospace,'Courier New',monospace;font-size:13px;letter-spacing:.01em}
.backup-noc .hi{color:var(--fg)}
.backup-noc .i{height:18px;width:18px;flex:none;display:inline-block;vertical-align:middle}
.backup-noc .i+span{min-width:0}
.backup-noc .mini .i,.backup-noc .sub .i,.backup-noc .link .i,.backup-noc .tag .i,.backup-noc .slim .i,.backup-noc .segment .i{width:15px;height:15px}
.backup-noc .green{--color:var(--green)}
.backup-noc .amber{--color:var(--amber)}
.backup-noc .red{--color:var(--red)}
.backup-noc .aqua{--color:var(--aqua)}
.backup-noc .blue{--color:var(--blue)}
.backup-noc .violet{--color:var(--violet)}
.backup-noc .grey{--color:var(--muted)}
.backup-noc .ink{color:var(--color)}
.backup-noc .dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--color);flex:none}
.backup-noc .row,.backup-noc .top,.backup-noc .spread,.backup-noc .sub,.backup-noc .tag,.backup-noc .sectiontitle,.backup-noc .head,.backup-noc .tabs,.backup-noc .segment,.backup-noc .pill,.backup-noc .flex,.backup-noc .legend,.backup-noc .field,.backup-noc .logo,.backup-noc .crumb,.backup-noc .itemname,.backup-noc .slug{display:flex;align-items:center;gap:9px}
.backup-noc .top{align-items:flex-start}
.backup-noc .spread,.backup-noc .head,.backup-noc .sectiontitle{justify-content:space-between}
.backup-noc .push{margin-left:auto}
.backup-noc .wrap{flex-wrap:wrap}
.backup-noc .tight{gap:6px}
.backup-noc .gap{gap:var(--gap)}
.backup-noc .column,.backup-noc .stack{display:flex;flex-direction:column;min-width:0;gap:var(--gap)}
.backup-noc .column{gap:4px}
.backup-noc .glyph{display:inline-grid;flex:none;place-items:center;width:34px;height:34px;border-radius:10px;color:var(--color);background:color-mix(in srgb,var(--color) 10%,transparent)}
.backup-noc .glyph .i{width:19px;height:19px}
.backup-noc .eyebrow,.backup-noc .kicker{text-transform:uppercase;letter-spacing:.105em;font-weight:700;font-size:12px;color:var(--color)}
.backup-noc .rule{width:1px;background:var(--line);height:24px;flex:none;margin-inline:5px}
.backup-noc header{height:68px;background:var(--nav);padding:0 var(--pad);display:flex;align-items:center;gap:20px;border-bottom:1px solid var(--edge);position:sticky;top:0;z-index:10;white-space:nowrap}
.backup-noc header .logo img{width:131px;display:block}
.backup-noc .brandtitle{display:flex;align-items:center;font-size:17px;font-weight:720;letter-spacing:-.035em;gap:10px;border-left:1px solid #394149;padding-left:20px;height:26px}
.backup-noc .brandtitle .i{color:var(--green)}
.backup-noc nav{display:flex;align-self:stretch;gap:6px;margin-left:clamp(4px,1.45vw,32px)}
.backup-noc nav button{color:#b0bbc6;font-weight:560;position:relative;padding:0 14px;gap:8px;letter-spacing:-.02em}
.backup-noc nav button:after{content:"";height:3px;position:absolute;left:10px;right:10px;bottom:-1px;border-radius:6px;background:transparent}
.backup-noc nav button:hover{color:white;background:#ffffff04}
.backup-noc nav button.selected{color:var(--green)}
.backup-noc nav button.selected:after{background:var(--green)}
.backup-noc .count{background:#463525;color:var(--amber);min-width:20px;padding:1px 5px;font-weight:730;text-align:center;font-size:12px;border-radius:6px}
.backup-noc .tools{margin-left:auto;gap:7px}
.backup-noc .btn,.backup-noc .square,.backup-noc .select,.backup-noc .search{background:#1b2026;border:1px solid #333c45;border-radius:8px;min-height:38px;white-space:nowrap;padding:0 14px;font-size:14px;font-weight:590;color:#e1e7ed}
.backup-noc .square{width:36px;min-height:35px;padding:0;color:#bec9d4}
.backup-noc .tools .btn{min-height:35px;font-size:13px}
.backup-noc .btn:hover,.backup-noc .square:hover,.backup-noc .select:hover,.backup-noc .btn.active{background:#272f37;border-color:#485461;color:white}
.backup-noc .btn.primary{background:var(--green);border-color:var(--green);color:#0f2d20;font-weight:680}
.backup-noc .primary:hover{background:#a4f5c5}
.backup-noc .slim{font-size:13px;min-height:33px;padding-inline:12px}
.backup-noc .btn.block{width:100%}
.backup-noc .link{color:#c2ceda;font-size:13px;font-weight:600;gap:5px;white-space:nowrap}
.backup-noc .link:hover{color:var(--green)}
.backup-noc .select,.backup-noc .search{position:relative;display:inline-flex;align-items:center;gap:9px;padding:0 12px;background:#191e24}
.backup-noc .select select{appearance:none;width:100%;z-index:1;padding:8px 30px 8px 12px}
.backup-noc .select{padding:0}
.backup-noc .select>.i:first-child{position:absolute;left:12px;color:var(--muted)}
.backup-noc .select>.i:first-child+select{padding-left:39px}
.backup-noc .select>.i:last-child{position:absolute;right:10px;pointer-events:none;width:15px;color:var(--muted)}
.backup-noc option{color:var(--fg);background:var(--bg)}
.backup-noc .select select:focus-visible{border-radius:6px}
.backup-noc .search{background:#11151a;flex:1}
.backup-noc .search input{flex:1;min-width:0;outline:none;width:100%;font-weight:480}
.backup-noc .search:focus-within{border-color:var(--green)}
.backup-noc .search .i{color:var(--dim)}
.backup-noc main{padding:24px var(--pad) 0;min-width:0}
.backup-noc .intro{margin-bottom:19px;min-height:60px}
.backup-noc .intro .title{display:flex;gap:14px;align-items:center}
.backup-noc .sub{color:var(--muted);font-size:13px;gap:9px;margin-top:7px}
.backup-noc .sub .point{background:#475360;width:3px;height:3px;border-radius:100%}
.backup-noc .tag,.backup-noc .pill{display:inline-flex;padding:4px 9px;border-radius:6px;color:var(--color);font-size:12px;font-weight:640;background:color-mix(in srgb,var(--color) 11%,transparent);white-space:nowrap;gap:7px;line-height:1.4}
.backup-noc .tag .dot{width:6px;height:6px}
.backup-noc .pill{padding:5px 10px;font-size:13px}
.backup-noc .panel,.backup-noc .metric{border-radius:var(--rad);border:1px solid var(--edge);background:var(--bg);min-width:0;overflow:hidden}
.backup-noc .panel{position:relative}
.backup-noc .pad{padding:20px}
.backup-noc .head{padding:17px 20px;min-height:60px}
.backup-noc .head p{margin-top:4px;font-size:13px}
.backup-noc .line{border-bottom:1px solid var(--edge)}
.backup-noc .segment{gap:2px;padding:3px;background:#111519;border:1px solid #2e363f;border-radius:8px;width:max-content}
.backup-noc .segment button{font-size:13px;color:var(--muted);padding:6px 11px;border-radius:5px;font-weight:590;min-height:27px;white-space:nowrap}
.backup-noc .segment button.active{background:#2b323a;color:var(--fg);box-shadow:0 1px 3px #0002}
.backup-noc .segment button:hover{color:white}
.backup-noc .metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--gap)}
.backup-noc .metric{padding:17px 20px;position:relative;display:flex;align-items:flex-start;flex-direction:column;justify-content:center;gap:9px;background:linear-gradient(112deg,#191e23,#171b20);min-height:125px}
.backup-noc .metric:hover{border-color:#47525b;background-color:#20262b}
.backup-noc .metric .label{display:flex;gap:8px;align-items:center;font-size:14px;color:#c6cfd9;font-weight:580}
.backup-noc .label .i{color:var(--color);width:17px}
.backup-noc .metric .value{line-height:1.1;font-weight:735;font-size:32px;letter-spacing:-.055em;display:flex;align-items:baseline;gap:5px}
.backup-noc .value span{font-size:17px;color:#b6c1cc;letter-spacing:-.02em;font-weight:590}
.backup-noc .metric small{font-size:13px;letter-spacing:-.011em}
.backup-noc .trend{width:36%;position:absolute;right:18px;top:42%;height:38px;display:flex;align-items:center;gap:4px;color:var(--color)}
.backup-noc .trend .spark{width:100%;height:100%}
.backup-noc .trend .bar{flex:1;border-radius:3px;background:var(--color);opacity:.91;height:26px}
.backup-noc .trend.ring{width:64px;height:64px;top:20px}
.backup-noc .trend.ring svg{width:100%;height:100%}
.backup-noc .barh{height:6px;background:#313943;border-radius:4px;overflow:hidden}
.backup-noc .barh i{background:var(--color);display:block;height:100%;border-radius:4px}
.backup-noc .split{display:grid;grid-template-columns:minmax(0,2fr) minmax(338px,1fr);gap:var(--gap);align-items:stretch}
.backup-noc .two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--gap)}
.backup-noc .three{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--gap)}
.backup-noc .cover{display:grid;grid-template-columns:minmax(176px,1.38fr) 1fr minmax(146px,1.45fr) minmax(100px,.73fr) 15px;width:100%;align-items:center;gap:12px;min-height:51px;padding:7px 20px;border-top:1px solid var(--edge);text-align:left}
.backup-noc .tr{transition:background .13s;cursor:pointer}
.backup-noc .tr:hover,.backup-noc .tr.chosen{background:var(--hover)}
.backup-noc .tr.chosen{box-shadow:inset 3px 0 var(--green)}
.backup-noc .th{min-height:34px;background:#14181d;color:var(--muted);font-size:12px;font-weight:560;letter-spacing:.005em}
.backup-noc .itemname{min-width:0;gap:11px}
.backup-noc .itemname strong{font-size:14px;letter-spacing:-.02em;display:block}
.backup-noc .itemname small{display:block;margin-top:1px;letter-spacing:-.008em}
.backup-noc .itemname .glyph{width:32px;height:32px;border-radius:9px}
.backup-noc .when{color:#d9e0e8;font-size:13px}
.backup-noc .when small{display:block}
.backup-noc .chev{width:15px;color:#96a3af}
.backup-noc .chev .i{width:16px}
.backup-noc .track{display:flex;gap:4px;align-items:center;position:relative}
.backup-noc .track button{display:block;min-width:0;flex:1;background:var(--color);height:23px;border-radius:2.5px;opacity:.86}
.backup-noc .track .grey,.backup-noc .track .off{background:#38414a}
.backup-noc .track .amber,.backup-noc .track .red{opacity:1}
.backup-noc .track button:hover{transform:scaleY(1.22);opacity:1}
.backup-noc .track.long{gap:2px}
.backup-noc .track.long button{border-radius:1.5px}
.backup-noc .legend{gap:16px;color:#bac5d0;font-size:12px;flex-wrap:wrap}
.backup-noc .legend span{display:inline-flex;align-items:center;gap:7px}
.backup-noc .key{width:8px;height:8px;border-radius:2px;background:var(--color);display:inline-block}
.backup-noc .fine{padding:12px 20px;border-top:1px solid var(--edge);color:var(--muted);font-size:12px}
.backup-noc .cover .tag{justify-self:start}
.backup-noc .cover .th{font-size:12px}
.backup-noc .attention{display:flex;flex-direction:column;padding:20px;gap:14px;justify-content:space-between}
.backup-noc .attention .eyebrow{display:flex;align-items:center;gap:8px}
.backup-noc .attention h2{font-size:21px;letter-spacing:-.038em;margin:3px 0 6px}
.backup-noc .desc{font-size:14px}
.backup-noc .labelled{padding:11px 0;border-bottom:1px solid var(--edge);gap:12px}
.backup-noc .labelled>span:first-child{color:var(--muted)}
.backup-noc .labelled b{text-align:right;font-size:14px;overflow-wrap:anywhere}
.backup-noc .labelled:last-child{border-bottom:0}
.backup-noc .callout{padding:13px 14px;background:#12171b;border:1px solid #2b333b;border-radius:9px;font-size:13px;line-height:1.55;color:#c0cad5}
.backup-noc .callout b{display:block;color:var(--fg);font-size:14px;margin-bottom:5px}
.backup-noc .alertgroup{display:flex;gap:9px}
.backup-noc .alertgroup button{flex:1}
.backup-noc .alertgroup .btn:first-child{flex:1.25}
.backup-noc .warnbtn{background:#392c1f;color:#ffc476;border-color:#5b4328}
.backup-noc .warnbtn:hover{color:#ffcd8b;background:#473627;border-color:#936234}
.backup-noc .pic{display:flex;align-items:center;gap:10px}
.backup-noc .alerts-count{font-size:12px;color:var(--dim)}
.backup-noc .feed{display:flex;flex-direction:column}
.backup-noc .feed .logline{flex:1;min-height:56px;display:grid;grid-template-columns:34px 1fr auto;gap:10px;padding:11px 19px;border-top:1px solid var(--edge);width:100%}
.backup-noc .logline:hover{background:var(--hover)}
.backup-noc .logline strong{display:block;font-size:14px;font-weight:620;line-height:1.35}
.backup-noc .logline small{display:block;margin-top:3px}
.backup-noc .logline time{align-self:start;font-size:12px;color:var(--muted)}
.backup-noc .logline .glyph{width:32px;height:32px}
.backup-noc .chart{padding:0 20px 12px}
.backup-noc .chartval{display:flex;align-items:baseline;gap:8px;font-size:23px;font-weight:730;letter-spacing:-.04em}
.backup-noc .chartval span{font-size:13px;font-weight:550;color:var(--muted);letter-spacing:0}
.backup-noc .plot{position:relative;height:155px;margin:16px 11px 21px 56px}
.backup-noc .plot svg{height:100%;width:100%;overflow:visible;display:block}
.backup-noc .plot .tick,.backup-noc .plot .yy{position:absolute;font-size:11.7px;color:var(--dim);white-space:nowrap}
.backup-noc .tick{top:calc(100% + 8px);transform:translateX(-50%)}
.backup-noc .tick:last-child{transform:translateX(-94%)}
.backup-noc .yy{right:calc(100% + 10px);transform:translateY(-50%)}
.backup-noc .legend .dash{width:17px;height:0;border-bottom:2px solid var(--color)}
.backup-noc .legend .dash.dotted{border-bottom-style:dashed}
.backup-noc .chartfooter{border-top:1px solid var(--edge);padding:12px 20px;display:flex;justify-content:space-between;color:var(--muted);font-size:13px;gap:12px}
.backup-noc .chartfooter b{color:var(--fg);margin-left:6px}
.backup-noc .plotlabel{font-size:12px;display:block;position:absolute;background:#242b32;top:2px;left:10%;border:1px solid #424c57;border-radius:6px;padding:7px 10px;pointer-events:none;box-shadow:0 3px 18px #0003;white-space:nowrap}
.backup-noc footer{color:var(--dim);font-size:12px;padding:16px 0 21px}
.backup-noc footer .link{font-size:12px}
.backup-noc .tabs{border-bottom:1px solid var(--edge);margin-bottom:18px;gap:26px;overflow:auto}
.backup-noc .tabs button{border-bottom:2px solid transparent;padding:4px 0 13px;white-space:nowrap;font-weight:610;color:#acb8c4}
.backup-noc .tabs .active{border-color:var(--green);color:var(--green)}
.backup-noc .tabs button:hover{color:white}
.backup-noc .banner{display:flex;align-items:center;gap:11px;color:var(--color);background:color-mix(in srgb,var(--color) 6%,var(--nav));border:1px solid color-mix(in srgb,var(--color) 18%,var(--nav));padding:13px 16px;border-radius:10px;font-size:14px;line-height:1.5}
.backup-noc .banner .link{color:inherit;margin-left:auto}
.backup-noc .banner b{color:var(--color)}
.backup-noc .banner p{font-size:13px;margin-top:1px}
.backup-noc .currentline{stroke-dasharray:6 18;animation:flow 2s linear infinite}@keyframes flow{
.backup-noc to{stroke-dashoffset:-48}}
.backup-noc .listrow{display:grid;align-items:center;grid-template-columns:1.35fr 1fr .85fr 1fr 1fr 18px;gap:13px;text-align:left;width:100%;min-height:55px;border-top:1px solid var(--edge);padding:8px 20px;font-size:14px}
.backup-noc .listrow .tag,.backup-noc .logrow .tag{justify-self:start}
.backup-noc .listrow.th{min-height:36px;font-size:12px}
.backup-noc .listrow small{display:block}
.backup-noc .listrow:last-child{border-bottom:0}
.backup-noc .listrow .i.dim{width:15px}
.backup-noc .rows{padding:0 20px}
.backup-noc .kv{display:grid;grid-template-columns:1fr 1fr;gap:19px;padding:17px 20px}
.backup-noc .kv>div{min-width:0;overflow-wrap:anywhere}
.backup-noc .kv span{display:block;color:var(--muted);font-size:12px;margin-bottom:3px}
.backup-noc .kv strong{font-size:15px}
.backup-noc .toolbar{padding:15px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.backup-noc .toolbar .btn,.backup-noc .toolbar .select,.backup-noc .toolbar .search{min-height:37px}
.backup-noc .loggrid{display:grid;grid-template-columns:minmax(0,2.2fr) minmax(320px,1fr);align-items:start;gap:var(--gap)}
.backup-noc .logrow{display:grid;grid-template-columns:103px 113px minmax(170px,1fr) 100px 15px;align-items:center;gap:10px;min-height:60px;padding:9px 18px;border-top:1px solid var(--edge);text-align:left;width:100%}
.backup-noc .logrow.th{min-height:36px}
.backup-noc .logrow small{display:block;margin-top:2px}
.backup-noc .logrow .summary{font-weight:620;line-height:1.35}
.backup-noc .logrow .summary small{font-weight:490}
.backup-noc .logrow .itemname{gap:7px}
.backup-noc .logrow time{font-size:14px}
.backup-noc .detail-card{position:sticky;top:84px}
.backup-noc .detail-card .head{padding-bottom:13px}
.backup-noc .detailtitle{padding:15px 20px;border-bottom:1px solid var(--edge);background:#161a1e}
.backup-noc .detailtitle h2{margin-bottom:7px}
.backup-noc .timeline{padding:3px 20px 12px}
.backup-noc .step{display:flex;position:relative;gap:11px;padding-bottom:17px;text-align:left;width:100%;justify-content:flex-start;align-items:flex-start}
.backup-noc .step:last-child{padding-bottom:2px}
.backup-noc .step:not(:last-child):before{content:"";position:absolute;top:19px;left:8px;height:calc(100% - 19px);border-left:1px dashed #47525e}
.backup-noc .step .i{color:var(--color);margin-top:1px}
.backup-noc .step small{font-size:12px;display:block;line-height:1.45;margin-top:2px}
.backup-noc .step time{font-size:12px;color:var(--dim);white-space:nowrap}
.backup-noc .step b{font-size:14px;font-weight:605}
.backup-noc .step:hover b{color:white}
.backup-noc .note{padding:15px 18px;background:#14181c;border-top:1px solid var(--edge)}
.backup-noc .note p{font-size:13px}
.backup-noc .note h3{font-size:14px;margin-bottom:4px}
.backup-noc .footrow{padding:14px 20px;border-top:1px solid var(--edge);display:flex;justify-content:space-between;align-items:center;gap:10px}
.backup-noc .none{padding:60px 20px;text-align:center;display:grid;justify-items:center;gap:10px}
.backup-noc .none .glyph{width:44px;height:44px}
.backup-noc dialog{background:var(--bg);padding:0;color:var(--fg);border:1px solid #38424a;width:min(535px,96vw);border-radius:16px;box-shadow:0 14px 50px #0006;max-height:92dvh}
.backup-noc dialog.drawer{margin:0 0 0 auto;height:100dvh;max-height:100dvh;border-radius:0;width:min(500px,100vw);border:0;border-left:1px solid #39424a}
.backup-noc dialog::backdrop{background:#03070ba6;backdrop-filter:blur(3px)}
.backup-noc:has(dialog[open]){overflow:hidden}
.backup-noc dialog .head{background:#181d22;position:sticky;top:0;z-index:2}
.backup-noc dialog .introtext{font-size:16px;color:#c2cbd5}
.backup-noc .mainname{font-size:23px;letter-spacing:-.035em}
.backup-noc .toast{position:fixed;z-index:25;bottom:22px;left:50%;transform:translateX(-50%);max-width:94vw;border:1px solid #43545b;border-radius:10px;box-shadow:0 8px 30px #0004;background:#243239;color:#e2edf2;padding:14px 18px;font-size:14px;display:flex;gap:9px;align-items:center}
.backup-noc .toast[hidden],.backup-noc [hidden]{display:none!important}
.backup-noc .warntext{color:var(--red);font-size:13px}
.backup-noc .low{font-size:13px}
.backup-noc .menu{display:none}
@media(prefers-reduced-motion:reduce){
.backup-noc *{animation:none!important;transition:none!important}}
.backup-noc .metric .trend:not(.ring){width:32%}
.backup-noc .callout,.backup-noc .labelled span{overflow-wrap:anywhere}
.backup-noc .panel.pad.tr{text-align:left}
.backup-noc .itemname,.backup-noc .logline{font-weight:500}
.backup-noc .chart .legend span:first-child .dash{border-color:var(--green)}
.backup-noc .feed .logline{justify-content:stretch}
.backup-noc .alertgroup .btn{padding:0 10px}
.backup-noc .alertgroup .i{width:16px}
.backup-noc .chev,.backup-noc .ink{flex:none}
.backup-noc .attention h2{margin-bottom:6px}
.backup-noc .i{vertical-align:-.22em}
.backup-noc .logo:focus{outline-offset:5px}
@media(min-width:1720px){
.backup-noc .metric{min-height:138px}
.backup-noc .cover{min-height:57px}
.backup-noc .th{min-height:37px}
.backup-noc .plot{height:200px}
.backup-noc .attention{padding:23px}
.backup-noc .head{padding:19px 22px}
.backup-noc .metric .value{font-size:36px}
.backup-noc .itemname strong{font-size:15px}
.backup-noc .track button{height:26px}
.backup-noc .legend,.backup-noc .fine,.backup-noc .sub{font-size:13px}
.backup-noc .attention .callout,.backup-noc .attention p{font-size:15px}}
@media(max-width:1390px){
.backup-noc{--gap:13px;--pad:22px}
.backup-noc .cover{grid-template-columns:minmax(159px,1.45fr) .95fr minmax(132px,1.35fr) 94px 13px;padding:7px 16px;gap:9px}
.backup-noc .head{padding:15px 16px;min-height:55px}
.backup-noc .attention{padding:17px;gap:12px}
.backup-noc .fine,.backup-noc .footrow{padding-inline:16px}
.backup-noc .metric{padding:16px}
.backup-noc .metric .value{font-size:30px}
.backup-noc .metric small{font-size:12px}
.backup-noc nav{gap:2px;margin-left:6px}
.backup-noc nav button{padding:0 10px;font-size:13px}
.backup-noc header{gap:14px}
.backup-noc .brandtitle{padding-left:16px;font-size:16px}
.backup-noc header .logo img{width:122px}
.backup-noc .metric .trend.ring{width:56px;right:15px}
.backup-noc .logrow{grid-template-columns:93px 96px minmax(151px,1fr) 87px 13px;gap:8px;padding-inline:15px}
.backup-noc .chartfooter{padding-inline:16px}
.backup-noc .feed .logline{padding-inline:16px}}
@media(max-width:1190px){
.backup-noc{--pad:17px;--gap:12px}
.backup-noc header{gap:10px}
.backup-noc header .logo img{width:109px}
.backup-noc .brandtitle{padding-left:12px;font-size:15px}
.backup-noc header nav{gap:0;margin-left:auto}
.backup-noc header nav button{padding:0 9px}
.backup-noc nav .i{display:none}
.backup-noc .tools{gap:5px}
.backup-noc header .tools .btn{font-size:12px;padding:0 8px}
.backup-noc .split{grid-template-columns:minmax(0,1.85fr) minmax(326px,1fr)}
.backup-noc .metric .trend:not(.ring){width:28%;right:11px}
.backup-noc .metric .value{font-size:27px}
.backup-noc .metric .label{font-size:13px}
.backup-noc .metric{padding:14px;min-height:115px}
.backup-noc .metric .trend.ring{width:42px;right:13px;top:24px}
.backup-noc .track{gap:3px}
.backup-noc .cover{padding-inline:13px;gap:7px;grid-template-columns:1.6fr 1fr 1.1fr 90px 12px}
.backup-noc .itemname{gap:7px}
.backup-noc .itemname strong{font-size:13px}
.backup-noc .itemname small,.backup-noc .when,.backup-noc .fine{font-size:12px}
.backup-noc .glyph{width:30px;height:30px}
.backup-noc .attention{gap:10px;padding:15px}
.backup-noc .attention h2{font-size:19px}
.backup-noc .alertgroup .btn{font-size:13px}
.backup-noc .chartfooter{font-size:12px}
.backup-noc .chartfooter span:nth-child(3){display:none}
.backup-noc .loggrid{grid-template-columns:minmax(0,1.95fr) 314px}
.backup-noc .logrow{grid-template-columns:86px 80px minmax(142px,1fr) 82px 12px;font-size:13px;padding-inline:13px}
.backup-noc .logrow time{font-size:13px}
.backup-noc .chart{padding-inline:15px}
.backup-noc .legend{gap:11px}
.backup-noc .btn,.backup-noc .select{font-size:13px}
.backup-noc .chartval{font-size:20px}
.backup-noc .listrow{font-size:13px;gap:8px;padding-inline:14px}
.backup-noc .metric>.value span{font-size:15px}
.backup-noc .toolbar{padding:10px;gap:7px}
.backup-noc .search{min-width:145px}
.backup-noc .toolbar .select select{padding-left:9px}
.backup-noc .toolbar .select>.i:first-child+select{padding-left:33px}}
@media(min-width:940px){
.backup-noc.wall{--gap:11px;--pad:19px}
.backup-noc.wall header{height:51px}
.backup-noc.wall header nav{display:none}
.backup-noc.wall .intro{margin:0 0 12px;min-height:40px}
.backup-noc.wall h1{font-size:23px}
.backup-noc.wall .intro>div:first-child{display:flex;gap:24px;align-items:center}
.backup-noc.wall .sub{margin-top:0}
.backup-noc.wall .intro .btn{display:none}
.backup-noc.wall main{padding-top:12px}
.backup-noc.wall .metric{min-height:103px;padding:12px 16px;gap:5px}
.backup-noc.wall .metric .value{font-size:27px}
.backup-noc.wall .trend.ring{width:49px;top:11px}
.backup-noc.wall .cover{min-height:max(41px,calc(8.1vh - 24px));padding-block:4px}
.backup-noc.wall .cover.th{min-height:29px}
.backup-noc.wall .head{min-height:42px;padding:9px 16px}
.backup-noc.wall .segment button{padding:3px 9px;min-height:23px}
.backup-noc.wall .fine{padding-block:7px}
.backup-noc.wall .attention{padding:14px 17px;gap:8px}
.backup-noc.wall .labelled{padding:7px 0}
.backup-noc.wall .feed .logline{padding-block:5px;min-height:44px}
.backup-noc.wall .plot{height:clamp(88px,calc(45vh - 287px),280px);margin-top:10px}
.backup-noc.wall .chartfooter{padding-block:8px}
.backup-noc.wall footer{display:none}
.backup-noc.wall .chartval{font-size:20px}
.backup-noc.wall .callout{padding:9px 11px}}
@media(min-width:940px) and (max-height:800px){
.backup-noc.wall{--gap:8px;--pad:14px}
.backup-noc.wall .intro{margin-bottom:6px;min-height:34px}
.backup-noc.wall header{height:45px}
.backup-noc.wall main{padding-top:6px}
.backup-noc.wall .metric{min-height:86px;padding:8px 13px;gap:4px}
.backup-noc.wall .metric .value{font-size:24px}
.backup-noc.wall .metric small{font-size:12px}
.backup-noc.wall .head{min-height:35px;padding:6px 15px}
.backup-noc.wall .cover{min-height:34px;padding-block:2px}
.backup-noc.wall .cover .when small,.backup-noc.wall .cover .itemname small{display:none}
.backup-noc.wall .cover .glyph{height:26px;width:26px}
.backup-noc.wall .cover .glyph .i{width:16px}
.backup-noc.wall .attention{padding:10px 13px;gap:5px}
.backup-noc.wall .attention .callout{display:none}
.backup-noc.wall .labelled{padding:5px 0}
.backup-noc.wall .track button{height:17px}
.backup-noc.wall .feed .logline{min-height:38px;padding-block:5px}
.backup-noc.wall .logline small{display:none}
.backup-noc.wall .plot{height:clamp(76px,calc(100vh - 625px),175px)}
.backup-noc.wall .chartfooter{padding:6px 15px}
.backup-noc.wall .fine{padding-block:6px}
.backup-noc.wall .trend.ring{height:48px}
.backup-noc.wall .chartval{font-size:16px}}
@media(max-width:1020px){
.backup-noc header nav button{padding-inline:6px}
.backup-noc .brandtitle{font-size:14px}
.backup-noc .feed .logline{grid-template-columns:31px 1fr}
.backup-noc .logline time{display:none}
.backup-noc .legend{gap:8px}
.backup-noc .cover{grid-template-columns:minmax(130px,1.5fr) minmax(95px,1fr) 1fr 85px}
.backup-noc .cover .chev{display:none}
.backup-noc .coverage .th>i{display:none}
.backup-noc .metric .trend:not(.ring){width:24%}
.backup-noc .metric .trend{display:none}
.backup-noc .head h2{font-size:16px}
.backup-noc .seg button{font-size:12px}
.backup-noc .segment button{font-size:12px;padding-inline:8px}}
@media(max-width:939px){
.backup-noc header{display:flex;flex-wrap:wrap;height:auto;gap:0;padding:0 15px;padding-top:10px;position:relative}
.backup-noc .brandtitle{margin-left:15px}
.backup-noc .tools{margin-left:auto}
.backup-noc header nav{order:4;height:46px;width:100%;gap:13px;overflow-x:auto;margin:3px 0 0;justify-content:flex-start}
.backup-noc header nav button{padding:0 7px}
.backup-noc header nav .i{display:block}
.backup-noc .intro{align-items:flex-start;gap:14px;flex-wrap:wrap}
.backup-noc .intro h1{font-size:26px}
.backup-noc .split,.backup-noc .loggrid{grid-template-columns:1fr}
.backup-noc .metrics{grid-template-columns:1fr 1fr}
.backup-noc .metric .trend{display:flex}
.backup-noc .cover{grid-template-columns:1.45fr 1fr 1.25fr 94px}
.backup-noc .cover .chev{display:none}
.backup-noc .listrow{min-width:760px}
.backup-noc .wide{overflow:auto}
.backup-noc .two,.backup-noc .three{grid-template-columns:1fr}
.backup-noc .chartfooter span:nth-child(3){display:block}
.backup-noc .detail-card{position:static}
.backup-noc .feed .logline{grid-template-columns:34px 1fr auto}
.backup-noc .logline time{display:block}
.backup-noc .logrow{grid-template-columns:84px 88px minmax(130px,1fr) 94px 13px}
.backup-noc .toolbar .search{flex-basis:100%}
.backup-noc .tabs{gap:17px}
.backup-noc .mini .row{flex-wrap:wrap}
.backup-noc.wall .intro .row{display:none}
.backup-noc.wall .metric .trend{display:none}
.backup-noc.wall header nav{display:none}
.backup-noc.wall header{padding-bottom:10px}
.backup-noc.wall .stack>.split:last-child{display:none}}
@media(max-width:610px){
.backup-noc{--pad:12px;--gap:10px;--rad:12px}
.backup-noc .intro{gap:13px;margin-bottom:14px}
.backup-noc .intro h1{font-size:24px}
.backup-noc .intro .title{gap:9px}
.backup-noc .intro .sub{font-size:12px;gap:6px}
.backup-noc .intro>.row{width:100%}
.backup-noc .intro>.row>*{flex:1}
.backup-noc .tools .btn{display:none}
.backup-noc.wall .tools .btn{display:flex}
.backup-noc.wall .tools .square{display:none}
.backup-noc .tools .square{height:31px;width:32px;min-height:30px}
.backup-noc .cover{grid-template-columns:1.65fr 1fr 78px;padding:9px 10px;gap:7px}
.backup-noc .cover .when small{font-size:11px}
.backup-noc .cover .when{font-size:12px}
.backup-noc .cover .tag{font-size:11px;gap:4px;padding:4px 6px}
.backup-noc .track{grid-column:span 3;grid-row:2;gap:4px}
.backup-noc .track button{height:11px}
.backup-noc .track.long{gap:2px}
.backup-noc .cover.th>span:nth-child(3){display:none}
.backup-noc .metric,.backup-noc .metric .value{gap:5px}
.backup-noc .metric{padding:12px;min-height:105px}
.backup-noc .metric .value{font-size:24px}
.backup-noc .metric .trend{display:none}
.backup-noc .metric .label{font-size:12px;gap:5px}
.backup-noc .metric small{font-size:11.5px}
.backup-noc .metric .label svg{width:15px}
.backup-noc .metric .value span{font-size:14px}
.backup-noc header nav{gap:9px;justify-content:space-between}
.backup-noc header nav button{font-size:13px;padding:0 3px}
.backup-noc header nav .i{display:none}
.backup-noc .tabs{font-size:13px}
.backup-noc header .logo img{width:105px}
.backup-noc .itemname .glyph{width:29px;height:29px}
.backup-noc .cover .glyph{display:none}
.backup-noc .head{padding:12px 13px;flex-wrap:wrap}
.backup-noc .head h2{font-size:16px}
.backup-noc .fine{padding:12px;flex-wrap:wrap}
.backup-noc .fine .legend{font-size:11px}
.backup-noc .chartfooter{flex-wrap:wrap;gap:9px}
.backup-noc .chartfooter span:nth-child(3){display:none}
.backup-noc .chart .legend{font-size:12px}
.backup-noc .plot{margin-left:42px}
.backup-noc .plot .tick,.backup-noc .plot .yy{font-size:10px}
.backup-noc .plot .tick:nth-last-child(2){display:none}
.backup-noc .logrow{grid-template-columns:66px 1fr 78px;gap:7px;padding:9px 10px}
.backup-noc .logrow>*:nth-child(2),.backup-noc .logrow .chev,.backup-noc .logrow>span:last-child,.backup-noc .logrow .summary small{display:none}
.backup-noc .logrow .tag{font-size:11px;padding:4px 6px}
.backup-noc .logrow small{font-size:10px}
.backup-noc .logrow time{font-size:12px}
.backup-noc .toolbar .select{max-width:50%;flex:1}
.backup-noc .toolbar .select select{min-width:115px}
.backup-noc .toolbar{padding:10px}
.backup-noc .toolbar .link{padding:6px 8px}
.backup-noc .banner{flex-wrap:wrap}
.backup-noc .banner>div{flex:1}
.backup-noc .banner .link{margin-left:25px}
.backup-noc .footer,.backup-noc footer{flex-wrap:wrap;gap:10px}
.backup-noc main{padding-top:17px}
.backup-noc .row.tools{flex-wrap:nowrap}
.backup-noc .head .segment button{padding:4px 8px}
.backup-noc .alertgroup{flex-wrap:wrap}
.backup-noc .loggrid .panel{min-width:0}
.backup-noc .intro .btn{padding-inline:10px;font-size:13px}
.backup-noc .intro .select select{font-size:13px}
.backup-noc .head .link{font-size:12px}
.backup-noc .footrow{flex-wrap:wrap}
.backup-noc .eyebrow{font-size:11px}
.backup-noc .labelled b{max-width:55%}
.backup-noc dialog .pad{padding:15px}}

@media(min-width:940px) and (min-height:801px) and (max-height:980px){
.backup-noc.wall .cover:not(.th){min-height:clamp(43px,5vh,47px);padding-block:3px}
.backup-noc.wall .plot{height:clamp(80px,calc(100vh - 820px),136px)}
.backup-noc.wall .feed .logline{padding-block:3px}
.backup-noc.wall .attention{gap:6px}
.backup-noc.wall .feed .logline small{margin-top:0}}
@media(min-width:940px) and (max-height:865px){
.backup-noc.wall .callout,.backup-noc.wall .chartfooter{display:none}
.backup-noc.wall .logline small{display:none}
.backup-noc.wall .feed .logline{min-height:37px}
.backup-noc.wall .cover .itemname small,.backup-noc.wall .cover .when small{display:none}
.backup-noc.wall .cover:not(.th){min-height:35px}}
.backup-noc{width:100%;height:100dvh;overflow:auto;isolation:isolate;box-sizing:border-box}
.backup-noc .ico{display:inline-flex;color:inherit;align-items:center}
.backup-noc .ico svg{width:18px;height:18px}
.backup-noc .link .ico svg,.backup-noc .tag .ico svg{width:15px;height:15px}
.backup-noc .trend.ring{display:grid;place-items:center}
.backup-noc .trend.ring .ico{position:absolute}
.backup-noc .trend.ring .ico svg{width:20px;height:20px}
.backup-noc .busy{position:sticky;z-index:3;bottom:8px;padding:12px;background:#242f31;border:1px solid var(--line);border-radius:9px}
.backup-noc .notice{margin-bottom:16px}
.backup-noc .break{overflow-wrap:anywhere;min-width:0}
.backup-noc .entry-fields{overflow-wrap:anywhere;font-size:13px}
.backup-noc .levels{display:grid;grid-template-columns:1fr 78px 78px;gap:9px;align-items:center}
.backup-noc .levels input,.backup-noc .search input,.backup-noc .reason{border-radius:7px;padding:8px;background:#101418;border:1px solid var(--line);min-width:0}
.backup-noc .cover .itemname{justify-content:start;min-width:0}
.backup-noc .logrow .tag{white-space:normal;word-break:break-word}
.backup-noc .fine{flex-wrap:wrap}
.backup-noc .area-chart{width:100%;height:150px;margin:6px 0;display:block}
.backup-noc .daybars{display:flex;gap:4px;align-items:end;height:135px;width:100%;margin:10px 0;border-bottom:1px solid var(--line);background:repeating-linear-gradient(var(--line) 0 1px,transparent 1px 33px)}
.backup-noc .daybars button{flex:1;height:100%;align-items:end;gap:2px}
.backup-noc .daybars i{border-radius:3px 3px 0 0;background:var(--green);width:100%}
.backup-noc .daybars i+i{background:var(--blue)}
.backup-noc .daybars button:hover{background:#fff1}
.backup-noc .archive-row{padding:15px 18px;border-top:1px solid var(--edge);text-align:left;display:grid;grid-template-columns:1.45fr 1fr 1fr auto;gap:12px;width:100%}
.backup-noc .archive-row small{display:block}
.backup-noc .archive-row.finding-row{grid-template-columns:1fr 1.25fr 1.5fr .76fr;align-items:start;gap:20px;line-height:1.5}
.backup-noc .finding-row>span{display:grid;gap:5px;justify-items:start;white-space:normal}
.backup-noc .finding-row>span:last-child strong{color:#8be6c2}
@media(max-width:1024px){.backup-noc .archive-row.finding-row{grid-template-columns:1fr 1fr}}
@media(max-width:630px){.backup-noc .archive-row.finding-row{grid-template-columns:1fr}}
.backup-noc .panel .footrow{padding:14px 18px;flex-wrap:wrap}
.backup-noc .logrow .summary{overflow-wrap:anywhere}
.backup-noc .limit-select{max-width:100%;border:1px solid var(--edge);border-radius:6px;padding:8px}
.backup-noc .control-msg{padding:12px 14px;background:#101418;border-radius:8px}
.backup-noc .row label{display:flex;gap:6px}
.backup-noc button:focus-visible{outline:2px solid var(--green);outline-offset:-2px}
.backup-noc .event-facts{padding:0 20px 16px}
.backup-noc .confirm{display:flex;gap:10px;align-items:center}
.backup-noc .confirm input{width:18px;height:18px;flex:none;accent-color:var(--green)}
@media(max-width:610px){.backup-noc .archive-row{grid-template-columns:1fr auto}.backup-noc .brandtitle{font-size:14px}.backup-noc .tools .btn{font-size:0;gap:0;padding:8px}.backup-noc .intro .title{flex-wrap:wrap}.backup-noc .cover .itemname{white-space:normal}.backup-noc .sub{flex-wrap:wrap}.backup-noc .link{white-space:normal}.backup-noc .daybars{gap:2px}.backup-noc .spread.wrap{gap:9px}.backup-noc .metric .value{font-size:23px}.backup-noc .trend.ring{display:none}.backup-noc .trend{display:none}.backup-noc .search input{width:100%}.backup-noc .metric{min-width:0}}
@media(max-height:850px) and (min-width:940px){.backup-noc.wall .daybars{height:73px}.backup-noc.wall .head{min-height:36px;padding-block:7px}.backup-noc.wall .feed .logline{min-height:34px}}

.backup-noc .daybars{position:relative}
.backup-noc .daybars svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.backup-noc .daybars button{z-index:1}
.backup-noc .search input{border:none;background:none}
.backup-noc.wall .daybars{height:clamp(66px,calc(100dvh - 845px),116px)}
.backup-noc .title .tag{flex:none}
@media(max-width:610px){.backup-noc nav{overflow-y:hidden;scrollbar-width:none}.backup-noc header nav .ico{display:none}.backup-noc .tools{gap:4px}.backup-noc .tag{padding-inline:6px}.backup-noc .cover .tag{white-space:normal}}
`;
