import React, { useEffect, useRef } from "react";
import { Image, type ImageProps } from "react-native";
import { PERF_ENABLED, type Target, type Outcome } from "@/src/utils/clientPerformance";
import { startPhase } from "@/src/utils/performancePhases";

/** The source never leaves the component; only a fixed label and actual Image callbacks are recorded. */
export function MeasuredImage({ target, ...props }: ImageProps & { target: Target }) {
  const end = useRef<((outcome: Outcome) => void) | undefined>(undefined);
  useEffect(() => () => { end.current?.("cancelled"); end.current = undefined; }, [target]);
  if (!PERF_ENABLED) return <Image {...props} />;
  return <Image {...props}
    onLoadStart={() => {
      end.current?.("cancelled");
      end.current = startPhase(target, "image_load");
      props.onLoadStart?.();
    }}
    onLoad={(event) => { end.current?.("ok"); end.current = undefined; props.onLoad?.(event); }}
    onError={(event) => { end.current?.("failed"); end.current = undefined; props.onError?.(event); }}
  />;
}
