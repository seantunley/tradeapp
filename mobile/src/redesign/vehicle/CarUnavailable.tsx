/** Expired vehicles retain snapshot download and re-submission. Ordinary load failures keep Retry. */
import React from "react";
import { Text, View } from "react-native";

import { Page, PageHead } from "../Page";
import { NavIcon } from "../NavIcon";
import { phone as p, PhoneCard } from "../Phone";
import { HOME, useDesk } from "../tokens";
import { Back, Btn } from "../ui";

export function CarUnavailable({ expired, error, onBack, onRetry, onDownload, onResubmit }: {
  expired: boolean; error: string | null; onBack: () => void; onRetry: () => void; onDownload: () => void; onResubmit: () => void;
}) {
  const desk = useDesk();
  if (expired && !desk) return (
    <Page testID="submission-expired-state" style={p.page}>
      <Back label="Back" onPress={onBack} />
      <Text accessibilityRole="header" style={p.title}>This car has expired</Text>
      <PhoneCard>
        <View style={p.row}>
          <NavIcon name="clock" size={24} color={HOME.tiles.get.light} />
          <Text style={[p.label, p.grow]}>Last saved valuation</Text>
        </View>
        <Text style={p.small}>This record was archived or reached the end of its retention period. You can still download the last snapshot as a PDF.</Text>
        <Btn kind="success" style={[p.btn, p.primary]} block icon="download" label="Download snapshot" onPress={onDownload} testID="expired-download-pdf" />
        <View style={[p.edge, { marginVertical: 5 }]} />
        <Text style={p.label}>Need a new cover?</Text>
        <Btn kind="graphite" style={p.btn} block icon="getCover" iconColor={HOME.tiles.get.light} label="Re-submit the car" onPress={onResubmit} testID="expired-resubmit" />
      </PhoneCard>
    </Page>
  );
  return (
    <Page testID={expired ? "submission-expired-state" : "car-load-error"}>
      <Back label="Back" onPress={onBack} />
      {expired ? (
        <>
          <PageHead title="This car has expired"
            sub="The retention period has passed or this record was archived. Download the last snapshot or submit the car again for cover." />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            <Btn kind="primary" icon="download" label="Download snapshot" onPress={onDownload} testID="expired-download-pdf" />
            <Btn label="Re-submit the car" onPress={onResubmit} testID="expired-resubmit" />
          </View>
        </>
      ) : (
        <>
          <PageHead title="Couldn't open this car" sub={error || "Something went wrong loading it."} />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            <Btn kind="primary" label="Retry" onPress={onRetry} testID="car-load-retry" />
            <Btn label="Go back" onPress={onBack} />
          </View>
        </>
      )}
    </Page>
  );
}
