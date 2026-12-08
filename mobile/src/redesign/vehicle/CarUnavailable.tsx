/**
 * A car a dealer can't open (#621), in the Car Feed's page-not-found form (app.js notFound: the title, the line, the
 * buttons): an expired car keeps the snapshot download (the Trust Report stamped "SUBMISSION EXPIRED") and Re-submit;
 * a failed load says why, with Retry. Back on both.
 */
import React from "react";
import { View } from "react-native";

import { Page, PageHead } from "../Page";
import { Back, Btn } from "../ui";

export function CarUnavailable({ expired, error, onBack, onRetry, onDownload, onResubmit }: {
  expired: boolean; error: string | null; onBack: () => void; onRetry: () => void; onDownload: () => void; onResubmit: () => void;
}) {
  return (
    <Page testID={expired ? "submission-expired-state" : "car-load-error"}>
      <Back label="Back" onPress={onBack} />
      {expired ? (
        <>
          <PageHead title="This car has expired"
            sub="Its record is no longer available: the retention period has passed or it was archived. Download the last snapshot, or submit the car again for a new valuation." />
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
