import React, { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { Snapshot } from "../../../app/operations";

type Point = {instance:string; at:string; database_ms:number|null; api_p95_ms:number|null};
type Deployment = {status:string;items:{id:string;state:string;target:string;created_at_ms:number|null}[]};
export type Props = {data:Snapshot|null; offline:boolean; history:Point[]; deployments:Deployment|null; busy:boolean; actionMessage:string; onBack:()=>void; onRefresh:()=>void; onAction:(kind:"acknowledge"|"close-retired",id:string,reason?:string)=>Promise<void>};
type Icon = React.ComponentProps<typeof Ionicons>["name"];
const C={bg:"#0b111c",panel:"#111c2c",line:"#253449",text:"#ecf3fb",muted:"#9cacc1",blue:"#68b6ff",green:"#48d9a0",amber:"#f5bb65",red:"#ff7586"};
const NAV:{name:string;icon:Icon;detail:string}[]=[
  {name:"Overview",icon:"grid-outline",detail:"Live platform command centre"},
  {name:"Infrastructure",icon:"git-network-outline",detail:"Service topology and instance health"},
  {name:"Database",icon:"server-outline",detail:"PostgreSQL diagnostics and capacity"},
  {name:"Performance",icon:"pulse-outline",detail:"Request latency and application modules"},
  {name:"Incidents",icon:"alert-circle-outline",detail:"Incident lifecycle and alert delivery"},
  {name:"Deployments",icon:"rocket-outline",detail:"Release inventory and runtime identity"},
];
const human=(s:string)=>s.replace(/_/g," ").replace(/\b\w/g,x=>x.toUpperCase());
const num=(n:number|null|undefined)=>n==null||!Number.isFinite(n)?"—":n.toLocaleString("en-ZA",{maximumFractionDigits:2});
const latency=(n:number|null|undefined)=>n==null||!Number.isFinite(n)?"—":n===0?"<0.01 ms":num(n)+" ms";
const bytes=(n:number|null|undefined)=>n==null?"—":n>=1024**3?(n/1024**3).toFixed(2)+" GiB":(n/1024**2).toFixed(1)+" MiB";
const time=(s:string|null|undefined)=>s&&Number.isFinite(Date.parse(s))?new Date(s).toLocaleTimeString("en-ZA",{hour:"2-digit",minute:"2-digit",second:"2-digit"}):"—";
const tone=(s:string)=>["healthy","available","reporting","ready","resolved","delivered","running"].includes(s.toLowerCase())?C.green:["failed","error","unavailable","p0","p1"].includes(s.toLowerCase())?C.red:["degraded","stale","p2","acknowledged","open"].includes(s.toLowerCase())?C.amber:C.muted;
function Tag({value}:{value:string}){const color=tone(value);return <View style={[S.tag,{borderColor:color+"55",backgroundColor:color+"12"}]}><View style={[S.dot,{backgroundColor:color}]}/><Text style={{color,fontSize:11,fontWeight:"700"}}>{human(value)}</Text></View>}
function Panel({title,subtitle,children}:{title:string;subtitle?:string;children:React.ReactNode}){return <View style={S.panel}><Text style={S.h2}>{title}</Text>{subtitle&&<Text style={S.muted}>{subtitle}</Text>}<View style={{gap:8,marginTop:10}}>{children}</View></View>}
function Btn({label,onPress,icon,disabled=false}:{label:string;onPress:()=>void;icon?:Icon;disabled?:boolean}){return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={[S.button,disabled&&{opacity:.4}]}>{icon&&<Ionicons name={icon} size={16} color={C.blue}/>}<Text style={{color:C.text,fontSize:12,fontWeight:"600"}}>{label}</Text></Pressable>}
function Gauge({value}:{value:number|null}){return <View style={S.track}>{value!==null&&<View style={{height:6,borderRadius:4,backgroundColor:value>=90?C.red:value>=75?C.amber:C.blue,width:(Math.min(100,Math.max(0,value))+"%") as `${number}%`}}/>}</View>}
function Metric({title,value,detail,icon,accent=C.blue,gauge,width}:{title:string;value:string;detail:string;icon:Icon;accent?:string;gauge?:number|null;width:number}){return <View style={[S.metric,{width}]}><View style={S.between}><Text style={S.label}>{title}</Text><View style={[S.iconBox,{backgroundColor:accent+"14"}]}><Ionicons name={icon} color={accent} size={18}/></View></View><Text style={[S.big,{color:accent===C.red?C.red:C.text}]}>{value}</Text>{gauge!==undefined&&<Gauge value={gauge}/>}<Text style={S.small}>{detail}</Text></View>}
function Chart({history}:{history:Point[]}){
  const [instance,setInstance]=useState("");
  const [windowMin,setWindowMin]=useState(60);
  const [metric,setMetric]=useState<"api_p95_ms"|"database_ms">("api_p95_ms");
  const [selected,setSelected]=useState<number|null>(null);
  const [width,setWidth]=useState(0);
  const instances=useMemo(()=>Array.from(new Set(history.map(p=>p.instance))),[history]);
  const active=instances.includes(instance)?instance:instances[0];
  const rows=useMemo(()=>history.filter(p=>p.instance===active&&Number.isFinite(Date.parse(p.at))).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)),[history,active]);
  const end=rows.length?Date.parse(rows[rows.length-1].at):0;
  const start=end-windowMin*60000;
  const visible=rows.filter(p=>Date.parse(p.at)>=start);
  const max=Math.max(1,...visible.map(p=>p[metric]??0));
  const step=Math.pow(10,Math.floor(Math.log10(max/4)));
  const top=Math.max(1,Math.ceil(max/(4*step))*4*step);
  const plotW=Math.max(0,width-48),height=156;
  const coords=visible.map(p=>({x:(Date.parse(p.at)-start)/(windowMin*60000)*plotW,y:p[metric]===null?null:height-(p[metric] as number)/top*height,p}));
  const color=metric==="api_p95_ms"?C.blue:C.green;
  const selectedPoint=selected===null?null:visible.find(p=>Date.parse(p.at)===selected);
  return <Panel title="Latency trends" subtitle="Minute samples · individual instance · missing observations are gaps">
    <View style={[S.row,{flexWrap:"wrap"}]}>{(["api_p95_ms","database_ms"] as const).map(m=><Btn key={m} label={(metric===m?"● ":"")+(m==="api_p95_ms"?"API p95":"Database")} onPress={()=>{setMetric(m);setSelected(null)}}/>)}{[15,30,60].map(n=><Btn key={n} label={(windowMin===n?"● ":"")+n+"m"} onPress={()=>{setWindowMin(n);setSelected(null)}}/>)}</View>
    {instances.length>1&&<ScrollView horizontal showsHorizontalScrollIndicator={false}><View style={S.row}>{instances.map(id=><Btn key={id} label={(active===id?"● ":"")+id.slice(0,8)} onPress={()=>{setInstance(id);setSelected(null)}}/>)}</View></ScrollView>}
    <View onLayout={e=>setWidth(e.nativeEvent.layout.width)} style={{height:196}}>
      {!visible.some(p=>p[metric]!=null)?<View style={S.empty}><Ionicons name="analytics-outline" size={30} color={C.muted}/><Text style={S.muted}>No samples available in this window</Text></View>:<View style={{flex:1}}>
      {[0,1,2,3,4].map(i=><View key={i} style={{position:"absolute",top:i*height/4,left:0,right:0,flexDirection:"row",alignItems:"center"}}><Text style={[S.small,{width:44,fontSize:10}]}>{num(top*(1-i/4))}</Text><View style={{flex:1,height:1,backgroundColor:C.line}}/></View>)}
      <View style={{position:"absolute",left:48,top:0,width:plotW,height}}>
      {coords.map((a,i)=>{const b=coords[i+1];if(!b||a.y===null||b.y===null||Date.parse(b.p.at)-Date.parse(a.p.at)>90000)return null;const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);return <View key={a.p.at} pointerEvents="none" style={{position:"absolute",left:(a.x+b.x-len)/2,top:(a.y+b.y)/2,width:len,height:2,backgroundColor:color,transform:[{rotate:Math.atan2(dy,dx)+"rad"}]}}/>})}
      {coords.map(a=>a.y===null?null:<Pressable key={a.p.at} accessibilityLabel={time(a.p.at)+" "+latency(a.p[metric])} onPress={()=>setSelected(Date.parse(a.p.at))} hitSlop={6} style={{position:"absolute",left:a.x-4,top:a.y-4,width:8,height:8,borderRadius:4,backgroundColor:color,borderWidth:selected===Date.parse(a.p.at)?2:0,borderColor:C.text}}/>)}
      </View><View style={{position:"absolute",top:height+16,left:48,right:0,flexDirection:"row",justifyContent:"space-between"}}><Text style={S.small}>{time(new Date(start).toISOString())}</Text><Text style={S.small}>{time(new Date(end).toISOString())}</Text></View></View>}
    </View>
    <Text style={S.small}>{selectedPoint?time(selectedPoint.at)+" · "+latency(selectedPoint[metric]):"Select a plotted sample to inspect its value."}</Text>
  </Panel>
}
export function OperationsConsole(p:Props){
  const {width}=useWindowDimensions();
  const wide=width>=1100;
  const [page,setPage]=useState("Overview");
  const [noc,setNoc]=useState(false);
  const [search,setSearch]=useState("");
  const [filter,setFilter]=useState("All");
  const [reason,setReason]=useState("");
  const [closing,setClosing]=useState<string|null>(null);
  const [gridWidth,setGridWidth]=useState(0);
  const d=p.data;
  const services=d?.services??[];
  const healthy=services.filter(s=>s.status==="healthy").length;
  const failed=services.filter(s=>s.status==="failed"||s.status==="degraded").length;
  const unknown=services.length-healthy-failed;
  const open=d?.shared?.incidents.filter(i=>!i.resolved_at)??[];
  const stale=d?.shared?.instances.filter(i=>i.stale).length??0;
  const stats=d?.database.stats;
  const cache=stats&&stats.blks_read+stats.blks_hit>0?100*stats.blks_hit/(stats.blks_read+stats.blks_hit):null;
  const pool=d?.database.pool_size;
  const poolMax=d?.database.pool_max;
  const poolIdle=d?.database.pool_idle;
  const used=pool!=null&&poolIdle!=null?Math.max(0,pool-poolIdle):null;
  const poolPct=used!=null&&poolMax?100*used/poolMax:null;
  const status=p.offline?"Telemetry unavailable":!d?"Connecting to telemetry":failed||open.length||stale||d.incidents.length?"Attention required":"No issues in monitored signals";
  const statusColor=p.offline?C.red:!d?C.muted:failed||open.length||stale||d.incidents.length?C.amber:unknown||d.shared_status!=="available"?C.muted:C.green;
  const serviceRows=services.filter(s=>human(s.id).toLowerCase().includes(search.toLowerCase())&&(filter==="All"||filter==="Issues"&&["failed","degraded"].includes(s.status)||filter==="Unknown"&&!["healthy","failed","degraded"].includes(s.status)));
  const incidents=(d?.shared?.incidents??[]).filter(i=> (filter==="All"||filter==="Open"&&!i.resolved_at||filter==="Resolved"&&!!i.resolved_at)&& (i.message+" "+i.service).toLowerCase().includes(search.toLowerCase()));
  function navigate(name:string){setPage(name);setSearch("");setFilter("All");setClosing(null);setReason("")}
  const servicePanel=<Panel title="Service health" subtitle={healthy+" healthy · "+failed+" affected · "+unknown+" unverified"}>
    <View style={S.row}>{["All","Issues","Unknown"].map(v=><Btn key={v} label={(filter===v?"● ":"")+v} onPress={()=>setFilter(v)}/>)}</View>
    <TextInput accessibilityLabel="Filter services" placeholder="Find a service" placeholderTextColor={C.muted} value={search} onChangeText={setSearch} style={S.input}/>
    {(page==="Overview"?serviceRows.slice(0,8):serviceRows).map(s=><View key={s.id} style={S.tableRow}><View style={{flex:1,gap:3}}><Text style={S.body}>{human(s.id)}</Text><Text style={S.small}>{s.source??"Local telemetry"}</Text></View><Text style={S.small}>{latency(s.latency_ms)}</Text><Tag value={s.status}/></View>)}
    {!serviceRows.length&&<Text style={S.muted}>No matching service observations.</Text>}{page==="Overview"&&serviceRows.length>8&&<Btn label={"View all "+serviceRows.length+" matching services"} onPress={()=>navigate("Infrastructure")} icon="arrow-forward-outline"/>}
  </Panel>;
  const topology=<Panel title="Infrastructure topology" subtitle="Logical service roles · not a verified network map">
    <View style={S.node}><Ionicons name="cloud-outline" size={24} color={C.blue}/><Text style={S.body}>TradeApp application</Text><Tag value={services.find(s=>s.id==="api")?.status??"unknown"}/></View>
    <View style={S.connector}/>
    <View style={S.row}>{["database","secondary_host","replication"].map(id=><View key={id} style={[S.node,{flex:1}]}><Ionicons name={id==="secondary_host"?"cloud-outline":"server-outline"} size={20} color={C.blue}/><Text style={[S.body,{textAlign:"center",fontSize:12}]}>{human(id)}</Text><Tag value={services.find(s=>s.id===id)?.status??"unknown"}/></View>)}</View>
    <View style={S.connector}/><View style={S.node}><Ionicons name="layers-outline" size={22} color={C.blue}/><Text style={S.body}>Independent operations store</Text><Tag value={d?.shared_status??"unknown"}/></View>
    <Text style={S.small}>HA and recovery readiness are not verified by these observations.</Text>
  </Panel>;
  const incidentSummary=<Panel title="Incident centre" subtitle="Current observations and persistent records">
    <View style={S.between}><Text style={S.big}>{d?.shared_status==="available"?open.length:"—"}</Text><Btn label="Open incidents" icon="arrow-forward-outline" onPress={()=>{navigate("Incidents");setFilter("Open")}}/></View>
    {d?.incidents.map((i,index)=><View key={i.service+index} style={S.tableRow}><Tag value={i.severity}/><Text style={[S.body,{flex:1}]}>{i.message}</Text></View>)}
    {open.slice(0,3).map(i=><View key={i.id} style={S.tableRow}><Tag value={i.severity}/><Text style={[S.body,{flex:1}]}>{i.message}</Text></View>)}
    {!d?.incidents.length&&!open.length&&<Text style={S.muted}>No active observations in available data. Coverage may be incomplete.</Text>}
  </Panel>;
  const availableWidth=gridWidth||Math.max(0,width-(wide&&!noc?192:0)-(wide?32:24));
  const metricColumns=availableWidth>=1020?6:availableWidth>=600?3:availableWidth>=310?2:1;
  const metricWidth=Math.max(0,Math.floor((availableWidth-(metricColumns-1)*8)/metricColumns));
  const metricGrid=<View style={S.grid} onLayout={e=>setGridWidth(e.nativeEvent.layout.width)}>
    <Metric width={metricWidth} title="API latency · p95" value={latency(d?.api.p95_ms)} detail="Local request sample · last 60s" icon="speedometer-outline"/>
    <Metric width={metricWidth} title="Database response" value={latency(d?.database.latency_ms)} detail="Includes connection acquisition" icon="server-outline" accent={C.green}/>
    <Metric width={metricWidth} title="Server errors" value={num(d?.api.errors)} detail={num(d?.api.requests)+" sampled requests"} icon="warning-outline" accent={d?.api.errors?C.red:C.green}/>
    <Metric width={metricWidth} title="Database size" value={bytes(d?.database.size_bytes)} detail="Current PostgreSQL database" icon="disc-outline"/>
    <Metric width={metricWidth} title="Pool utilisation" value={used==null||poolMax==null?"—":used+" / "+poolMax} detail={num(pool)+" allocated · "+num(poolIdle)+" idle"} icon="git-network-outline" gauge={poolPct}/>
    <Metric width={metricWidth} title="Cache hit ratio" value={cache===null?"—":num(cache)+"%"} detail="Cumulative PostgreSQL counters" icon="flash-outline" gauge={cache}/>
  </View>;
  const columns=wide?S.columns:S.stack;
  const half=wide?S.half:S.full;
  const mainColumn=wide?S.mainColumn:S.full;
  const sideColumn=wide?S.sideColumn:S.full;
  return <View style={S.root}>
    {wide&&!noc&&<View style={S.sidebar}><View style={{gap:5,paddingBottom:14}}><Text style={{color:C.text,fontSize:21,fontWeight:"900",letterSpacing:1}}>TRADE<Text style={{color:C.blue}}>APP</Text></Text><Text style={[S.small,{letterSpacing:2}]}>OPERATIONS / CONTROL</Text></View><Text style={S.sectionLabel}>WORKSPACE</Text>{NAV.map(n=><Pressable accessibilityRole="button" key={n.name} onPress={()=>navigate(n.name)} style={[S.nav,page===n.name&&S.navActive]}><Ionicons name={n.icon} size={19} color={page===n.name?C.blue:C.muted}/><Text style={{color:page===n.name?C.text:C.muted,fontWeight:"600",fontSize:13,flex:1}}>{n.name}</Text>{page===n.name&&<View style={[S.dot,{backgroundColor:C.blue}]}/>}</Pressable>)}<View style={{flex:1}}/><View style={S.sidebarFoot}><Text style={S.small}>PLATFORM ADMINISTRATION</Text><Tag value={d?"reporting":"unknown"}/><Btn label="Back to TradeApp" icon="arrow-back-outline" onPress={p.onBack}/></View></View>}
    <View style={{flex:1,minWidth:0}}>
      <View style={[S.topbar,!wide&&{flexWrap:"wrap"}]}><View style={{flex:1,minWidth:150}}><Text style={S.small}>Operations  /  {page}</Text><Text style={S.topTitle}>Control Centre</Text></View><Tag value={p.offline?"unavailable":d?"reporting":"unknown"}/><Btn label="Refresh" icon="refresh-outline" onPress={p.onRefresh}/><Btn label={noc?"Exit NOC":"NOC mode"} icon="expand-outline" onPress={()=>setNoc(v=>!v)}/>{(!wide||noc)&&<Btn label="Exit" onPress={p.onBack}/>}</View>
      {(!wide||noc)&&<ScrollView horizontal style={{flexGrow:0}} contentContainerStyle={{padding:10,gap:8}}>{NAV.map(n=><Btn key={n.name} label={(page===n.name?"● ":"")+n.name} onPress={()=>navigate(n.name)}/>)}</ScrollView>}
      <ScrollView style={{flex:1}} contentContainerStyle={{padding:wide?16:12,gap:12,width:"100%",alignSelf:"center"}}>
        <View style={S.between}><View style={{flex:1}}><Text style={S.heading}>{page==="Overview"?"Platform overview":page}</Text><Text style={S.muted}>{NAV.find(n=>n.name===page)?.detail}</Text></View><Text style={S.small}>Last snapshot {time(d?.observed_at)} · ~5s polling</Text></View>
        <View style={[S.banner,{borderColor:statusColor+"66"}]}><Ionicons name={p.offline?"cloud-offline-outline":"pulse-outline"} size={25} color={statusColor}/><View style={{flex:1,gap:4}}><Text style={{color:statusColor,fontSize:15,fontWeight:"700"}}>{status}</Text><Text style={S.small}>HA not verified · {unknown} unverified services · {stale} stale instances · local and shared scopes distinguished</Text></View><Tag value={d?.shared_status??"unknown"}/></View>
        {page==="Overview"&&<>{metricGrid}<View style={columns}><View style={[mainColumn,S.columnStack]}><Chart history={p.history}/>{servicePanel}</View><View style={[sideColumn,S.columnStack]}>{incidentSummary}{topology}</View></View></>}
        {page==="Infrastructure"&&<><View style={columns}><View style={half}>{topology}</View><View style={half}>{servicePanel}</View></View><Panel title="Reporting instances" subtitle="Last heartbeat from independent telemetry store">{d?.shared?.instances.map(i=><View key={i.id} style={S.tableRow}><Text style={[S.body,{flex:1}]}>{i.id.slice(0,12)}</Text><Text style={S.small}>{time(i.observed_at)}</Text><Tag value={i.stale?"stale":"reporting"}/></View>)}{!d?.shared?.instances.length&&<Text style={S.muted}>No instance inventory available.</Text>}</Panel></>}
        {page==="Database"&&<>{metricGrid}<View style={columns}><View style={mainColumn}><Chart history={p.history}/></View><View style={sideColumn}><Panel title="PostgreSQL counters" subtitle="Cumulative since statistics reset; not per-second rates">{[["Active DB backends",stats?.numbackends],["Committed transactions",stats?.xact_commit],["Rolled-back transactions",stats?.xact_rollback],["Deadlocks",stats?.deadlocks],["Blocks read from disk",stats?.blks_read],["Cache block hits",stats?.blks_hit],["Temporary data",stats?.temp_bytes]].map(([label,value],i)=><View key={String(label)} style={S.tableRow}><Text style={[S.body,{flex:1}]}>{label}</Text><Text style={S.body}>{i===6?bytes(value as number):num(value as number)}</Text></View>)}</Panel></View></View></>}
        {page==="Performance"&&<>{metricGrid}<Chart history={p.history}/><View style={columns}><View style={mainColumn}><Panel title="Application modules" subtitle="Local rolling sample · request and error counts">{Object.entries(d?.modules??{}).sort((a,b)=>b[1].errors-a[1].errors).map(([name,v])=><View key={name} style={S.tableRow}><Text style={[S.body,{flex:1}]}>{human(name)}</Text><Text style={S.small}>{v.requests} requests</Text><Tag value={v.errors?"degraded":"healthy"}/><Text style={S.small}>{v.errors} errors</Text></View>)}</Panel></View><View style={sideColumn}><Panel title="Background tasks" subtitle="Task presence only; not proof of successful executions">{d?.jobs?.map(j=><View key={j.id} style={S.tableRow}><Text style={[S.body,{flex:1}]}>{human(j.id)}</Text><Tag value={j.status}/></View>)}{!d?.jobs?.length&&<Text style={S.muted}>No registered tasks.</Text>}</Panel></View></View></>}
        {page==="Incidents"&&<>{incidentSummary}<Panel title="Incident history" subtitle="Persistent lifecycle and audited actions"><View style={S.row}>{["All","Open","Resolved"].map(v=><Btn key={v} label={(filter===v?"● ":"")+v} onPress={()=>setFilter(v)}/>)}</View><TextInput accessibilityLabel="Search incidents" value={search} onChangeText={setSearch} placeholder="Search service or message" placeholderTextColor={C.muted} style={S.input}/>{incidents.map(i=><View key={i.id} style={[S.node,{alignItems:"stretch",gap:10}]}><View style={S.row}><Tag value={i.severity}/><Text style={[S.body,{flex:1}]}>{i.message}</Text><Tag value={i.resolved_at?"resolved":i.acknowledged_at?"acknowledged":"open"}/></View><Text style={S.small}>{human(i.service)} · Alert {i.notified_at?"delivered":i.last_attempt?"attempted":"not confirmed"}</Text>{!i.resolved_at&&<View style={[S.row,{flexWrap:"wrap"}]}>{!i.acknowledged_at&&<Btn label="Acknowledge" disabled={p.busy} onPress={()=>void p.onAction("acknowledge",i.id)}/>}<Btn label="Close retired instance" disabled={p.busy} onPress={()=>{setClosing(i.id);setReason("")}}/></View>}{closing===i.id&&!i.resolved_at&&<><TextInput accessibilityLabel="Closure reason" style={S.input} placeholder="Reason (retired instances only)" placeholderTextColor={C.muted} value={reason} onChangeText={setReason} maxLength={500}/><View style={S.row}><Btn label="Confirm closure" disabled={p.busy||reason.trim().length<5} onPress={()=>{void p.onAction("close-retired",i.id,reason.trim());setClosing(null)}}/><Btn label="Cancel" onPress={()=>setClosing(null)}/></View></>}</View>)}{!incidents.length&&<Text style={S.muted}>No matching incident records available.</Text>}<Text accessibilityLiveRegion="polite" style={S.body}>{p.actionMessage}</Text></Panel></>}
        {page==="Deployments"&&<><View style={columns}><View style={half}><Panel title="Runtime identity"><Text style={S.label}>Commit</Text><Text selectable style={S.body}>{d?.deployment.version??"Unknown"}</Text><Text style={S.label}>Region</Text><Text style={S.body}>{d?.deployment.region??"Unknown"}</Text></Panel></View><View style={half}><Panel title="Provider inventory"><Tag value={p.deployments?.status??"unavailable"}/><Text style={S.muted}>Read-only Vercel adapter. Rollback and failover controls require provisioning and safety approval.</Text></Panel></View></View><Panel title="Deployment history">{p.deployments?.items.map(i=><View key={i.id} style={S.tableRow}><View style={{flex:1}}><Text style={S.body}>{human(i.target)}</Text><Text selectable style={S.small}>{i.id}</Text></View><Text style={S.small}>{i.created_at_ms?new Date(i.created_at_ms).toLocaleString("en-ZA"):"Unknown time"}</Text><Tag value={i.state}/></View>)}{!p.deployments?.items.length&&<Text style={S.muted}>No deployment records available.</Text>}</Panel></>}
        <Text style={[S.small,{textAlign:"center",paddingVertical:12}]}>TRADEAPP OPERATIONS · Observations only · No automatic HA certification</Text>
      </ScrollView>
    </View>
  </View>
}
const S=StyleSheet.create({
root:{flex:1,flexDirection:"row",backgroundColor:C.bg},sidebar:{width:192,backgroundColor:"#0e1725",borderRightWidth:1,borderColor:C.line,padding:12,gap:5},sidebarFoot:{gap:12,borderTopWidth:1,borderColor:C.line,paddingTop:16},sectionLabel:{fontSize:10,letterSpacing:1.5,color:C.muted,fontWeight:"700",marginBottom:8},nav:{flexDirection:"row",alignItems:"center",gap:9,padding:9,borderRadius:8},navActive:{backgroundColor:"#1b304a"},topbar:{paddingHorizontal:20,paddingVertical:12,borderBottomWidth:1,borderColor:C.line,backgroundColor:"#0e1725",flexDirection:"row",alignItems:"center",gap:10},topTitle:{fontSize:16,fontWeight:"700",color:C.text},heading:{fontSize:25,fontWeight:"800",color:C.text,letterSpacing:-.6},h2:{fontSize:16,fontWeight:"700",color:C.text},body:{fontSize:13,color:C.text,fontWeight:"500"},muted:{fontSize:12,color:C.muted,lineHeight:18},small:{fontSize:11,color:C.muted,lineHeight:16},label:{fontSize:12,color:C.muted,fontWeight:"600"},big:{fontSize:27,fontWeight:"800",color:C.text,fontVariant:["tabular-nums"]},row:{flexDirection:"row",alignItems:"center",gap:8},between:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:10},grid:{flexDirection:"row",flexWrap:"wrap",gap:8},metric:{flexGrow:0,flexShrink:0,minWidth:0,padding:12,borderRadius:9,borderWidth:1,borderColor:C.line,backgroundColor:C.panel,gap:5},iconBox:{padding:7,borderRadius:8},panel:{minWidth:0,backgroundColor:C.panel,borderWidth:1,borderColor:C.line,borderRadius:9,padding:12,flexGrow:0,flexShrink:0,alignSelf:"stretch"},columns:{flexDirection:"row",alignItems:"flex-start",gap:12},stack:{gap:12},columnStack:{gap:12},half:{flex:1,minWidth:0},mainColumn:{flex:2,minWidth:0},sideColumn:{flex:1,minWidth:0},full:{width:"100%",minWidth:0},tag:{flexDirection:"row",alignItems:"center",alignSelf:"flex-start",gap:6,borderWidth:1,borderRadius:20,paddingVertical:4,paddingHorizontal:8},dot:{width:7,height:7,borderRadius:4},button:{flexDirection:"row",alignItems:"center",gap:6,borderWidth:1,borderColor:C.line,borderRadius:7,paddingHorizontal:10,paddingVertical:8,backgroundColor:"#18263a"},track:{height:6,borderRadius:4,backgroundColor:"#26374d",overflow:"hidden"},banner:{flexDirection:"row",alignItems:"center",gap:12,borderWidth:1,borderRadius:10,padding:14,backgroundColor:C.panel},tableRow:{flexDirection:"row",alignItems:"center",gap:10,borderBottomWidth:1,borderColor:C.line,paddingVertical:7},input:{color:C.text,borderWidth:1,borderColor:C.line,borderRadius:7,padding:10,fontSize:13,backgroundColor:C.bg},node:{borderWidth:1,borderColor:C.line,borderRadius:8,backgroundColor:"#142238",alignItems:"center",padding:8,gap:5},connector:{width:1,height:9,backgroundColor:C.muted,alignSelf:"center"},empty:{flex:1,justifyContent:"center",alignItems:"center",gap:10}
});
