export const tasks: Record<string, [string, string, string]> = {
  sign_in: [
    "Sign-in",
    "Authentication requests",
    "Separate incorrect credentials from server errors. Compare sign-in stages with the first Home screen load.",
  ],
  home: [
    "Home",
    "Sampled first screen loads",
    "Compare first opens and return visits in Performance. A slow first screen can include work on the device.",
  ],
  get_cover: [
    "Get Cover",
    "New submissions",
    "Compare submission failures with photo transfers. A validation response does not mean a server outage.",
  ],
  photos: [
    "Photo upload",
    "Upload requests",
    "Compare storage operation times in Topology & flows. Retries can increase the request count.",
  ],
  trust_report: [
    "Trust Report",
    "PDF requests",
    "Check retrieval of original photos and report generation separately. Storage traffic includes other workflows.",
  ],
  give_cover: [
    "Give Cover",
    "Cover requests",
    "Check whether a cover was saved before suggesting a retry. Separate business rule refusals from server failures.",
  ],
};
