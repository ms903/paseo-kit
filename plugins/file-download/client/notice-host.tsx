import { useToast } from "@getpaseo/plugin/client/react-native";
import { useEffect, useRef } from "react";
import { subscribeNotices, type Notice } from "./downloads";
import { localizeDownloadError, useDownloadLabels, type Translate } from "./messages";

function formatNotice(notice: Notice, t: Translate): string {
  switch (notice.code) {
    case "alreadyRunning":
      return t("alreadyRunning");
    case "downloading":
      return t("downloadingFile", { name: notice.name ?? "" });
    case "downloaded":
      return t("downloadedFile", { name: notice.name ?? "" });
    case "failed":
      return t("downloadFailed", {
        name: notice.name ?? "",
        error: localizeDownloadError(notice.error, t) || (notice.error ?? ""),
      });
    default:
      return notice.message;
  }
}

/**
 * Renders nothing. Plugin toasts need a mounted component, and the save shortcut runs outside any,
 * so this sidebar footer item stays mounted and shows the shortcut's notices.
 */
export function NoticeHost() {
  const toast = useToast();
  const { t } = useDownloadLabels();
  const translateRef = useRef(t);
  translateRef.current = t;
  useEffect(
    () =>
      subscribeNotices((notice) => {
        const text = formatNotice(notice, translateRef.current);
        if (notice.variant === "error") toast.error(text);
        else toast.show(text, { variant: notice.variant });
      }),
    [toast],
  );
  return null;
}
