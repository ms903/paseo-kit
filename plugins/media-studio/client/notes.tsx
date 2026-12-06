import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Image, Pressable, Text, View } from "react-native";
import { formatTimecodeShort } from "../shared/media";
import { notesListRpc, notesRemoveRpc, type MediaInfo, type ReviewNote } from "../shared/rpc";
import type { FilmFrame } from "./timeline";
import { messages } from "./i18n";
import { timeAgo } from "./ui";
import { kit } from "./ui-kit";

/** Notes sent about a file, newest first; shared by every client through the daemon. */
export function useNotes(path: string) {
  const list = useRpc(notesListRpc);
  return useQuery({
    queryKey: ["media-studio", "notes", path],
    queryFn: async () => (await list({ path })).notes.slice().reverse(),
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

/** The history of review notes, each a jump target. */
export function NotesList({
  theme,
  info,
  notes,
  onJump,
  frames,
  locale,
}: {
  theme: PluginTheme;
  info: MediaInfo;
  notes: readonly ReviewNote[];
  frames?: readonly FilmFrame[];
  onJump(note: ReviewNote): void;
  locale: string;
}) {
  const { t } = useTranslation(messages);
  const remove = useRpc(notesRemoveRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  const { colors } = theme;
  const short = (value: number) => formatTimecodeShort(value, info.fps, info.duration);
  if (notes.length === 0) {
    return (
      <View style={{ paddingVertical: 18, alignItems: "center", gap: 6 }}>
        <Icon name="MessagesSquare" size={18} color={colors.foregroundMuted} />
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, textAlign: "center" }}>{t("notes.empty")}</Text>
      </View>
    );
  }
  return (
    <View style={{ gap: 2 }}>
      {notes.map(note => {
        const stale = note.fileModifiedAt !== info.modifiedAt;
        const at = note.inPoint ?? note.time;
        const where = note.inPoint !== null ? `${short(at)} → ${short(note.outPoint ?? at)}` : short(at);
        const frame = !stale && frames?.length ? frames.reduce((nearest, candidate) =>
          Math.abs(candidate.time - at) < Math.abs(nearest.time - at) ? candidate : nearest) : undefined;
        return <View key={note.id} style={{ flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderColor: kit(theme).c.lineSoft }}>
          <Pressable accessibilityRole="button" accessibilityLabel={where + " · " + note.text} onPress={() => onJump(note)}
            style={state => ({ flex: 1, minWidth: 0, minHeight: 56, flexDirection: "row", alignItems: "center",
              paddingVertical: 8, paddingHorizontal: 6, gap: 9, borderRadius: 7,
              backgroundColor: state.pressed ? kit(theme).c.press : (state as { hovered?: boolean }).hovered ? kit(theme).c.hover : "transparent" })}>
            <View style={{ width: 52, height: 34, borderRadius: 5, overflow: "hidden", alignItems: "center",
              justifyContent: "center", backgroundColor: kit(theme).c.well }} aria-hidden>
              {frame ? <Image source={{ uri: frame.uri }} resizeMode="cover" style={{ width: "100%", height: "100%" }} /> :
                <Icon name={info.hasVideo ? "Film" : "AudioLines"} size={16} color={colors.foregroundMuted} />}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <Text style={{ color: colors.foreground, fontSize: 14, lineHeight: 19, fontWeight: "500" }} numberOfLines={4}>{note.text}</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 7, rowGap: 2 }}>
                <Text style={{ color: colors.accent, fontSize: 12, fontVariant: ["tabular-nums"], fontWeight: "600" }}>{where}</Text>
                <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{timeAgo(note.createdAt, locale)}</Text>
                {stale && <Text style={{ color: kit(theme).tone("warning").fg, fontSize: 11 }}>{t("notes.stale")}</Text>}
              </View>
              {(note.agentTitle || note.framePath) && <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                {[note.agentTitle, note.framePath && t("notes.withFrame")].filter(Boolean).join(" · ")}
              </Text>}
            </View>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t("notes.delete")}
            onPress={() => { void remove({ path: info.path, id: note.id })
              .then(() => queryClient.invalidateQueries({ queryKey: ["media-studio", "notes", info.path] }))
              .catch(error => toast.error(error instanceof Error ? error.message : String(error))); }}
            style={({ pressed }) => ({ width: 40, height: 44, alignItems: "center", justifyContent: "center",
              borderRadius: 6, backgroundColor: pressed ? kit(theme).c.press : "transparent" })}>
            <Icon name="Trash2" size={15} color={colors.foregroundMuted} />
          </Pressable>
        </View>;
      })}
    </View>
  );
}
