import React, { useEffect, useState } from "react";
import { Asset } from "expo-asset";
import { isAppVisible, onAppVisible } from "@/src/utils/appVisible";
import { sastDayStart, sastStartOfDay } from "@/src/utils/sast";

// Crops keep the vehicle above the headline. Only today's src is requested.
const photos = [
  { asset: require("@/assets/images/stock/desktop/hilux-white.webp"), position: "51% 50%" },
  { asset: require("@/assets/images/stock/desktop/merc.webp"), position: "30% 55%" },
  { asset: require("@/assets/images/stock/desktop/polo.webp"), position: "50% 65%" },
  { asset: require("@/assets/images/stock/desktop/ranger.webp"), position: "60% 60%" },
  { asset: require("@/assets/images/stock/desktop/x3.webp"), position: "40% 54%" },
  { asset: require("@/assets/images/stock/desktop/swift.webp"), position: "50% 60%" },
];
const day = 86_400_000;
const epoch = sastDayStart(1970, 1, 1).getTime();

export function photoForDate(now: Date) {
  const days = (sastStartOfDay(now).getTime() - epoch) / day;
  return photos[((days % photos.length) + photos.length) % photos.length];
}

export function useDailyPhoto() {
  const [photo, setPhoto] = useState(() => photoForDate(new Date()));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function sync() {
      clearTimeout(timer);
      if (!isAppVisible()) return;
      const now = new Date();
      setPhoto(photoForDate(now));
      timer = setTimeout(sync, sastStartOfDay(now).getTime() + day - now.getTime());
    }
    sync();
    const stop = onAppVisible(sync);
    return () => { clearTimeout(timer); stop(); };
  }, []);
  return photo;
}

const fill = { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" } as const;

function DesktopImage() {
  const photo = useDailyPhoto();
  const [failed, setFailed] = useState<typeof photo>();
  const fallback = failed === photo;
  const src = Asset.fromModule(fallback ? require("@/assets/images/stock/hilux-white.jpg") : photo.asset).uri;
  return <img className="signin-vehicle" src={src} alt="" fetchPriority="high" style={{ ...fill, objectPosition: fallback ? "center" : photo.position }}
    onLoad={e => { e.currentTarget.dataset.loaded = "true"; }}
    onError={fallback ? undefined : () => setFailed(photo)} />;
}

export function SignInImage({ desk }: { desk: boolean }) {
  if (desk) return <DesktopImage />;
  return <img src={Asset.fromModule(require("@/assets/images/stock/hilux-white-mobile.webp")).uri}
    alt="" fetchPriority="high" style={fill} />;
}
