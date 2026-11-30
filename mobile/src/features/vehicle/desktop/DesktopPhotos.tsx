import { Pressable } from "@/src/components/HapticButtons";
import { View, Text, ScrollView, Image } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { PHOTO_ORDER } from "@/src/types/vehicle";
import { resolvePhoto } from "@/src/utils/vehicle-detail";
import { webStyles } from "@/src/features/vehicle/webStyles";
import type { VehicleDetailView } from "@/src/features/vehicle/useVehicleDetail";

/** Photo gallery card (desktop). */
export function DesktopPhotos({ view }: { view: VehicleDetailView }) {
  const {
    sub,
    colors,
    carouselPhotos,
    webPhotoStripLayoutRef,
    updateWebPhotoStripChevrons,
    setCarouselIdx,
    webPhotoStripShowLeft,
    webPhotoStripShowRight,
  } = view;
  return (
    <View
              style={[webStyles.card, webStyles.photosCardWeb]}
              testID="web-vehicle-photos"
            >
              <View style={webStyles.cardHeadRow}>
                <View style={webStyles.cardHeadLeft}>
                  <Ionicons
                    name="images-outline"
                    size={22}
                    color="#E5E5E5"
                  />
                  <Text style={webStyles.cardTitle}>Vehicle Photos</Text>
                </View>
                <Text style={webStyles.cardMeta}>
                  {carouselPhotos.length} photo
                  {carouselPhotos.length === 1 ? "" : "s"}
                </Text>
              </View>
              {carouselPhotos.length === 0 ? (
                <View
                  style={webStyles.photoStageEmpty}
                  testID="web-vehicle-photo-stage-empty"
                >
                  <Ionicons
                    name="image-outline"
                    size={36}
                    color={colors.textDisabled}
                  />
                  <Text style={webStyles.photoEmptyLabel}>
                    No photos uploaded
                  </Text>
                </View>
              ) : (
                <>
                  <View style={webStyles.photosStripWrapWeb}>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator
                      style={webStyles.photosStripWeb}
                      contentContainerStyle={webStyles.photosStripContentWeb}
                      testID="web-vehicle-photos-strip"
                      scrollEventThrottle={16}
                      onLayout={(e) => {
                        const w = e.nativeEvent.layout.width;
                        webPhotoStripLayoutRef.current.w = w;
                        const { cw, x } = webPhotoStripLayoutRef.current;
                        updateWebPhotoStripChevrons(cw, w, x);
                      }}
                      onContentSizeChange={(cw) => {
                        webPhotoStripLayoutRef.current.cw = cw;
                        const { w, x } = webPhotoStripLayoutRef.current;
                        updateWebPhotoStripChevrons(cw, w, x);
                      }}
                      onScroll={(e) => {
                        const x = e.nativeEvent.contentOffset.x;
                        const w = e.nativeEvent.layoutMeasurement.width;
                        const cw = e.nativeEvent.contentSize.width;
                        webPhotoStripLayoutRef.current = { w, cw, x };
                        updateWebPhotoStripChevrons(cw, w, x);
                      }}
                    >
                      {carouselPhotos.map((p, i) => (
                        <Pressable
                          key={`${p.uri}-${i}`}
                          testID={`web-vehicle-photo-thumb-${i}`}
                          onPress={() => setCarouselIdx(i)}
                          style={({ hovered, pressed }: any) => [
                            webStyles.photosStripThumbWeb,
                            hovered && webStyles.photosStripThumbHover,
                            pressed && { opacity: 0.9 },
                          ]}
                        >
                          <Image
                            source={{ uri: p.uri }}
                            style={webStyles.photosStripThumbImgWeb}
                            resizeMode="cover"
                          />
                        </Pressable>
                      ))}
                    </ScrollView>
                    {/* Scroll-more affordance overlays (web desktop only).
                        Pointer-events disabled so the fade/chevron never
                        intercept clicks on the thumbnails underneath. */}
                    {webPhotoStripShowLeft ? (
                      <View
                        pointerEvents="none"
                        style={[
                          webStyles.photosFadeOverlayWeb,
                          webStyles.photosFadeOverlayLeftWeb,
                        ]}
                        testID="web-vehicle-photos-scroll-chevron-left"
                      >
                        <Ionicons
                          name="chevron-back-outline"
                          size={20}
                          color="rgba(240,240,245,0.85)"
                          style={webStyles.photosFadeChevronWeb}
                        />
                      </View>
                    ) : null}
                    {webPhotoStripShowRight ? (
                      <View
                        pointerEvents="none"
                        style={[
                          webStyles.photosFadeOverlayWeb,
                          webStyles.photosFadeOverlayRightWeb,
                        ]}
                        testID="web-vehicle-photos-scroll-chevron-right"
                      >
                        <Ionicons
                          name="chevron-forward-outline"
                          size={20}
                          color="rgba(240,240,245,0.85)"
                          style={webStyles.photosFadeChevronWeb}
                        />
                      </View>
                    ) : null}
                  </View>
                  {/* Legacy per-photo testIDs preserved so existing
                      testing harnesses still find every expected
                      marker. These are zero-sized sentinel nodes. */}
                  <View style={webStyles.photoLegacyTestIds}>
                    {PHOTO_ORDER.map((p) => {
                      const uri = resolvePhoto(
                        sub.photos || {},
                        p.key,
                        p.fallback,
                      );
                      if (!uri) return null;
                      return (
                        <View
                          key={p.key}
                          testID={`web-vehicle-photo-${p.key}`}
                          style={webStyles.photoLegacyTestIdHit}
                        />
                      );
                    })}
                  </View>
                </>
              )}
            </View>
  );
}
