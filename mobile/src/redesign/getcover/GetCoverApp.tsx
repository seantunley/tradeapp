import React, { useCallback, useRef } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { requestDiscPhoto } from "../scan/galleryRequest";
import { useBoard } from "../submissions/useBoard";
import { useScopedLoad } from "../useScopedLoad";
import { Page } from "../Page";
import { newCar } from "../nav";
import { NavIcon } from "../NavIcon";
import { phone as p, PhoneCard, PhoneRow } from "../Phone";
import { C } from "../tokens";
import { Btn } from "../ui";
import { SubmissionAttention } from "../SubmissionAttention";
import { loadDrafts } from "./SavedDrafts";

export function GetCoverApp() {
  const router = useRouter();
  const selection = useRef(0);
  useFocusEffect(useCallback(() => () => { selection.current++; }, []));
  const upload = async () => {
    const attempt = ++selection.current;
    const generation = authGeneration();
    const current = () => generation === authGeneration() && attempt === selection.current;
    let photo: ImagePicker.ImagePickerResult | undefined;
    if (Platform.OS === "web") {
      // A browser allows the file chooser only during the original tap, before routing.
      try {
        photo = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ImagePicker.MediaTypeOptions.Images, base64: true, quality: 0.9,
        });
      } catch (error) {
        if (current()) toast.error("Couldn't open the photo", error);
        return;
      }
      if (photo.canceled || !current()) return;
    }
    router.push({ pathname: "/scan", params: { gallery: requestDiscPhoto(photo) } });
  };
  const drafts = useScopedLoad(loadDrafts, { clearOnDenied: true });
  const board = useBoard("progress");
  // A shared, in-flight Home read may include completed valuations.
  const current = board.cards.filter((c) => c.status === "progress").slice(0, 3);
  const count = drafts.data?.rows.length;
  return (
    <Page head={false} style={p.page} testID="get-cover">
      <Text accessibilityRole="header" style={p.title}>
        Get cover
      </Text>
      <PhoneCard mint>
        <Text accessibilityRole="header" style={p.name}>
          New vehicle
        </Text>
        <Btn
          kind="primary"
          icon="getCover"
          label="Scan licence disc"
          style={[p.btn, p.primary, { minHeight: 54 }]}
          onPress={() => router.push("/scan")}
          testID="start-camera"
        />
        <View style={p.row}>
          <Btn
            kind="graphite"
            small
            icon="upload"
            label="Upload photo"
            style={[p.btn, p.grow]}
            textStyle={{ flexShrink: 1 }}
            onPress={upload}
            testID="upload-disc"
          />
          <Btn
            kind="graphite"
            small
            icon="type"
            label="Enter manually"
            style={[p.btn, p.grow]}
            textStyle={{ flexShrink: 1 }}
            onPress={() => router.push(newCar())}
            testID="manual-vehicle"
          />
        </View>
      </PhoneCard>
      <Pressable
        accessibilityRole="link"
        testID="saved-drafts-link"
        onPress={() => router.push("/saved-drafts" as never)}
      >
        <PhoneCard>
          <View style={p.row}>
            <NavIcon name="edit" size={18} color={C.white} />
            <Text style={[p.label, p.grow]}>Saved drafts</Text>
            <Text style={p.meta}>
              {drafts.error ? "Retry" : count == null ? "…" : `${count}${drafts.data?.next ? "+" : ""} draft${count === 1 ? "" : "s"}`}
            </Text>
            <NavIcon name="chevron" size={17} color={C.paper} />
          </View>
        </PhoneCard>
      </Pressable>
      <View>
        <View style={[p.row, p.edge]}>
          <Text style={[p.name, p.grow]} accessibilityRole="header">
            Covers received
          </Text>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="View all valuations"
            onPress={() => router.push("/submissions")}
            style={[p.row, { minHeight: 48 }]}
          >
            <Text style={p.link}>View all</Text>
            <NavIcon name="chevron" size={16} color={C.sky} />
          </Pressable>
        </View>
        {board.error ? (
          <View style={p.row}>
            <Text role="alert" style={[p.small, p.grow]}>
              Couldn’t refresh valuations.
            </Text>
            <Btn small label="Retry" onPress={board.reload} />
          </View>
        ) : null}
        {board.loading ? (
          <Text style={p.meta}>Loading valuations…</Text>
        ) : board.hasData && !current.length ? (
          <Text style={[p.small, { paddingTop: 16 }]}>No valuations in progress.</Text>
        ) : null}
        {current.map((c) => {
          const n = c.raw.open_cover_count ?? c.covers;
          return (
            <PhoneRow
              key={c.id}
              title={c.title}
              photo={c.photo}
              meta={c.sub}
              onPress={() => router.push(`/vehicle/${encodeURIComponent(c.id)}` as never)}
              testID={`received-${c.id}`}
            >
              <Text style={p.small}>
                <Text style={{ color: C.green }}>{n ? `${n} cover${n === 1 ? "" : "s"}` : "Awaiting covers"}</Text>
                {n && c.topValue != null ? ` · ${c.top}` : ""}
              </Text>
              {c.needsCheck ? <SubmissionAttention /> : null}
            </PhoneRow>
          );
        })}
      </View>
    </Page>
  );
}
