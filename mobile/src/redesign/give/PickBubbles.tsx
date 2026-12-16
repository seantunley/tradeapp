import React, { useEffect, useMemo, useState } from "react";
import { AccessibilityInfo, Animated, Image, PanResponder, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Defs, Ellipse, Line, Path, RadialGradient, Stop } from "react-native-svg";
import { heading } from "../fonts";
import { C } from "../tokens";
import { pickKey, type Picks } from "./picks";
import { darkBadge, pickLogo, riddara } from "./pickLogos";

const photos = [require("@/assets/images/stock/hilux-white.jpg"), require("@/assets/images/stock/x3.jpg"),
  require("@/assets/images/stock/polo.jpg"), require("@/assets/images/stock/merc.jpg")];
const clamp = (x: number, low: number, high: number) => Math.max(low, Math.min(x, high));

function arrange(w: number, h: number, step: number, count: number) {
  const wide = w > 1.42 * h;
  const n = Math.ceil(count / (wide ? 5 : 3));
  const rows = step === 0 ? Array.from({ length: n }, (_, i) => Math.ceil((i + 1) * count / n) - Math.ceil(i * count / n))
    : step === 1 ? (wide ? [4] : [2, 2]) : (wide ? [3, 2] : [2, 1, 2]);
  const size = Math.min(w / (Math.max(...rows) + (step === 2 ? .58 : .32)), h / (rows.length + .15), step ? 220 : 157);
  const width = Math.min(w, size * (Math.max(...rows) + .7)), height = Math.min(h, (rows.length + .55) * size);
  return rows.flatMap((count, r) => Array.from({ length: count }, (_, j) => {
    const x = w / 2 + ((j + .5) / count - .5) * width;
    const y = h / 2 + ((r + .5) / rows.length - .5) * height;
    return { ax: x, ay: y, x, y, size, d: size, dx: new Animated.Value(x), dy: new Animated.Value(y),
      tilt: new Animated.Value(0), scale: new Animated.Value(1), held: false };
  }));
}

type Ball = ReturnType<typeof arrange>[number];

// Keep animation out of React state. A dragged sphere displaces its neighbours, then eases back.
function move(balls: Ball[], w: number, h: number, targets: number[], t: number, still: boolean) {
  balls.forEach((a, i) => {
    a.d += (targets[i] * a.size - a.d) * (still ? 1 : .24);
    if (a.held) return;
    const drift = still ? 0 : a.size * .17;
    a.x += (a.ax + Math.sin(t / 576 + i * 2.4) * drift - a.x) * .12;
    a.y += (a.ay + Math.cos(t / 673 + i * 2.4) * drift - a.y) * .12;
  });
  for (let pass = 0; pass < 6; pass++) {
    balls.forEach((a, i) => {
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j], dx = b.x - a.x || .01, dy = b.y - a.y;
        const dist = Math.hypot(dx, dy), push = ((a.d + b.d) / 2 + 4 - dist) / dist;
        if (push <= 0) continue;
        const share = a.held ? 0 : b.held ? 1 : .5;
        a.x -= dx * push * share;
        a.y -= dy * push * share;
        b.x += dx * push * (1 - share);
        b.y += dy * push * (1 - share);
      }
      a.x = clamp(a.x, a.d / 2, w - a.d / 2);
      a.y = clamp(a.y, a.d / 2, h - a.d / 2);
    });
  }
  for (const a of balls) {
    a.dx.setValue(a.x - a.size / 2);
    a.dy.setValue(a.y - a.size / 2);
    a.scale.setValue(a.d / a.size);
    a.tilt.setValue(still ? 0 : clamp((a.x - a.ax) * .16, -16, 16));
  }
}

function Speedometer({ index, vote, colour, still }: { index: number; vote: number; colour: string; still: boolean }) {
  const [angle] = useState(() => new Animated.Value(-84));
  useEffect(() => {
    const target = vote === 2 ? 70 : vote === 1 ? 24 : vote < 0 ? -80 : -60 + index * 30;
    if (still) { angle.setValue(target); return; }
    const anim = Animated.spring(angle, { toValue: target, useNativeDriver: Platform.OS !== "web", tension: 90, friction: 6 });
    anim.start();
    return () => anim.stop();
  }, [index, angle, vote, still]);
  return <>
    <Svg width="100%" height="100%" viewBox="0 0 100 100">
      {Array.from({ length: 25 }, (_, j) => <Line key={j} x1={50} x2={50} y1={10} y2={j % 3 ? 14 : 18}
        transform={`rotate(${j * 7 - 84} 50 50)`} strokeWidth={j % 3 ? 1.2 : 2.5} stroke={j <= 3 + 4.5 * index ? colour : C.fog} />)}
    </Svg>
    <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ rotate: angle.interpolate({ inputRange: [-90, 90], outputRange: ["-90deg", "90deg"] }) }] }]}>
      <Svg width="100%" height="100%" viewBox="0 0 100 100">
        <Path d="M47 50L50 18L53 50Z" fill={colour} />
        <Circle cx={50} cy={50} r={4} fill={C.ink} stroke={colour} strokeWidth={2} />
      </Svg>
    </Animated.View>
  </>;
}

// Capture the simulation position when the gesture starts.
function dragResponder(ball: Ball, still: boolean, onDragStart: () => void) {
  let x = 0, y = 0;
  const release = () => { ball.held = false; };
  return PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) => !still && Math.hypot(g.dx, g.dy) > 9,
    onPanResponderGrant: () => { x = ball.x; y = ball.y; ball.held = true; onDragStart(); },
    onPanResponderMove: (_, g) => { ball.x = x + g.dx; ball.y = y + g.dy; },
    onPanResponderRelease: release,
    onPanResponderTerminate: release,
  });
}

function createPressGuard() {
  let dragged = false;
  return {
    reset: () => { dragged = false; },
    markDragged: () => { dragged = true; },
    canChoose: () => !dragged,
  };
}

function Sphere({ a, step, index, vote, still, choose, label }: {
  label: string;
  a: Ball; step: number; index: number; vote: number; still: boolean; choose: (pass: boolean) => void;
}) {
  const badge = step === 0 ? pickLogo(label) : undefined;
  const dark = step > 0 || darkBadge(label);
  const wordmark = step === 0 && pickKey(label) === "riddara";
  const colour = vote === 2 ? "#ffcf84" : vote === 1 ? "#78efbc" : "#b4c7da";
  const [press] = useState(createPressGuard);
  const pan = useMemo(() => dragResponder(a, still, press.markDragged), [a, still, press]);
  const mark = vote === 2 ? "★" : vote === 1 ? "♥" : "−";
  const desc = vote === 2 ? "Favourite" : vote === 1 ? "Liked" : vote < 0 ? "Passed" : "No preference";
  const size = a.size;
  return <Animated.View {...pan.panHandlers} style={[s.ball, { width: size, height: size,
    transform: [{ translateX: a.dx }, { translateY: a.dy }, { perspective: 460 },
      { rotateY: a.tilt.interpolate({ inputRange: [-16, 16], outputRange: ["-16deg", "16deg"] }) }, { scale: a.scale }],
    ...(Platform.OS === "web" && { touchAction: "none" as const }) }]}>
    <Pressable accessibilityRole="button" accessibilityLabel={label + (step === 2 ? " km" : "") + ", " + desc}
      accessibilityHint="Tap to like, tap again to favourite, hold to pass" testID={"pick-" + pickKey(label)}
      onPressIn={press.reset}
      onPress={() => { if (press.canChoose()) choose(false); }} onLongPress={() => { if (press.canChoose()) choose(true); }} delayLongPress={530}
      style={[s.face, { opacity: vote < 0 ? .55 : 1, backgroundColor: dark ? "#12212d" : C.white }]}>
      {step === 2 ? <Speedometer index={index} colour={colour} vote={vote} still={still} /> :
        step === 1 ? <Image source={photos[index]} resizeMode="cover" style={s.photo} /> : <>
          {wordmark ? <Svg width="74%" height="28%" viewBox="0 0 172 16"><Path d={riddara} /></Svg>
            : badge ? <Image source={badge} resizeMode="contain" style={s.logo} /> : null}
          <Text adjustsFontSizeToFit numberOfLines={badge ? 1 : 2}
            style={[s.make, { color: dark ? C.white : C.ink, fontSize: size * Math.min(badge ? .127 : .18, (badge ? 1.38 : 1.65) / label.length) }]}>{label}</Text>
        </>}
      {step ? <Text style={[s.name, { fontSize: size * (step === 1 ? .14 : .125), bottom: step === 1 ? "16%" : "14%" }]}>
        {label}{step === 2 ? "\nkm" : ""}</Text> : null}
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Svg width="100%" height="100%" viewBox="0 0 100 100">
          <Defs><RadialGradient id={"gloss" + index} cx="50%" cy="50%" fx="40%" fy="35%" r="50%">
            <Stop offset="0" stopColor="#fff" stopOpacity={.02} /><Stop offset=".58" stopColor="#fff" stopOpacity={0} />
            <Stop offset=".94" stopColor="#001830" stopOpacity={.34} /><Stop offset="1" stopColor="#d2eeff" stopOpacity={.28} />
          </RadialGradient></Defs>
          <Circle cx={50} cy={50} r={50} fill={`url(#gloss${index})`} />
          <Ellipse cx={39} cy={14} rx={26} ry={8} rotation={-16} origin="39,14" fill="white" opacity={.29} />
          <Path d="M12 24Q28 2 56 4" fill="none" stroke="white" strokeWidth={1.7} opacity={.82} />
          <Circle cx={50} cy={50} r={vote > 0 ? 47.5 : 49} fill="none" stroke={colour} strokeWidth={vote > 0 ? 5 : 1} />
        </Svg>
      </View>
    </Pressable>
    {vote ? <Text style={[s.mark, { pointerEvents: "none", color: colour, borderColor: colour, fontSize: size * .14, lineHeight: size * .205 }]}>{mark}</Text> : null}
  </Animated.View>;
}

export function PickBubbles({ names, step, picks, onPick }: {
  names: string[]; step: number; picks: Picks; onPick: (key: string, pass: boolean) => void;
}) {
  const [{ width, height }, measure] = useState({ width: 0, height: 0 });
  const [still, reduce] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(reduce);
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", reduce);
    return () => sub.remove();
  }, []);
  const balls = useMemo(() => width && height && names.length ? arrange(width, height, step, names.length) : [],
    [width, height, step, names.length]);
  useEffect(() => {
    if (!balls.length) return;
    const targets = names.map(name => {
      const v = picks[pickKey(name)];
      return v === 2 ? (step ? 1.2 : 1.32) : v === 1 ? 1.13 : v === -1 ? .78 : 1;
    });
    // Fit dense selections, including ten favourites on a short phone.
    const demand = targets.reduce((sum, n) => sum + n * n, 0) * balls[0].size ** 2;
    const fit = Math.min(1, Math.sqrt(width * height * .84 / demand));
    const sizes = targets.map(v => v * fit);
    let frame = 0, last = -100;
    const tick = (t: number) => {
      if (t - last >= 30) { move(balls, width, height, sizes, t, still); last = t; }
      if (!still) frame = requestAnimationFrame(tick);
    };
    tick(0);
    return () => cancelAnimationFrame(frame);
  }, [balls, names, picks, step, width, height, still]);
  return <View style={{ flex: 1, minHeight: step ? 245 : 325 }} onLayout={e => measure(e.nativeEvent.layout)}>
    {balls.map((a, index) => {
      const key = pickKey(names[index]);
      return <Sphere key={key} label={names[index]} a={a} step={step} index={index} vote={picks[key] || 0}
        still={still} choose={pass => onPick(key, pass)} />;
    })}
  </View>;
}

const s = StyleSheet.create({
  ball: { position: "absolute", top: 0, left: 0, borderRadius: 999, boxShadow: "0 9px 12px rgba(0,0,0,.48)" },
  face: { flex: 1, alignItems: "center", justifyContent: "center", borderRadius: 999, overflow: "hidden" },
  photo: { width: "100%", height: "100%" },
  logo: { width: "68%", height: "54%", marginTop: "-4%" },
  make: { ...heading(700), textAlign: "center", maxWidth: "84%" },
  name: { ...heading(700), position: "absolute", color: C.white, textAlign: "center", textShadowColor: C.void, textShadowRadius: 5 },
  mark: { position: "absolute", top: "4%", right: "4%", textAlign: "center", width: "23%", aspectRatio: 1,
    backgroundColor: C.ink, borderRadius: 999, borderWidth: 1.5, overflow: "hidden" },
});
