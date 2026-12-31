/** What the user reads for each error code. */
const MESSAGES: Record<string, string> = {
  network: "Can’t reach the platform. Check your internet connection.",
  bad_response: "The platform gave an answer that this app can’t read. Try again later.",
  unavailable: "The platform’s protected service isn’t answering. Try again later.",
  unverified: "The platform returned a request that failed this app’s security check, so it isn’t shown.",
  not_found: "The platform didn’t return one of your requests. What you see is the last copy this app received.",
  unauthorized: "The platform didn’t accept your sign-in certificate.",

  sign_in_cancelled: "Sign-in was cancelled.",
  google_unavailable: "The platform can’t complete Google sign-ins right now. Try again later.",
  bad_code: "Google didn’t complete the sign-in. Try again.",
  bad_id_token: "The platform couldn’t confirm your Google account. Try again.",

  publish_unsure: "This app couldn’t confirm that your request was published. Select “Publish request” again. It won’t be published twice.",
  expiry_out_of_range: "The platform rejected the closing time. Check that your computer’s clock is right, or choose fewer days.",
  bad_params: "The platform rejected what you entered. Check it and try again.",

  tender_mismatch: "The tenders have changed. Check your selection and try again.",
  conflict: "Some of these tenders are already chosen. Check your selection and try again.",
  award_unsure: "This app couldn’t confirm your choice. Wait until the list updates, then check it before you choose again.",
  retention_ended: "Choosing has ended for this request.",

  request_expired: "This request no longer accepts tenders.",
  already_tendered: "You already submitted a tender on this request.",
  submit_unsure: "This app couldn’t confirm that your tender arrived. Check My tenders before you submit it again.",

  storage: "This app couldn’t save its data on this computer. Check the free disk space and try again.",
  sign_out_failed: "This app couldn’t delete its data on this computer, so you are still signed in. Close other programs that use its files and try again.",
  write_failed: "The file couldn’t be saved there. Choose another folder and try again.",
  read_failed: "The file couldn’t be read. Choose it again.",
  bad_backup: "This isn’t a backup file from this app, or it is damaged. Nothing was restored.",
  other_platform: "This backup file is for another platform. Nothing was restored.",
};

export const message = (code: string): string => MESSAGES[code] ?? "Something went wrong. Try again.";
