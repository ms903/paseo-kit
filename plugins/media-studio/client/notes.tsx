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
import { Badge as KitBadge, kit, mono, motion } from "./ui-kit";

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
      <View style={{ paddingVertical: 22, alignItems: "center", gap: 8 }}>
        <View style={{ width: 36, height: 36, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: kit(theme).c.well,
          borderWidth: 1, borderColor: kit(theme).c.lineSoft }}>
          <Icon name="MessageSquareDashed" size={16} color={kit(theme).c.muted} />
        </View>
        <Text style={{ color: kit(theme).c.muted, fontSize: 12, lineHeight: 17, textAlign: "center", maxWidth: 260 }}>{t("notes.empty")}</Text>
      </View>
    );
  }
  return (
    <View style={{ gap: 6 }}>
      {notes.map(note => {
        const stale = note.fileModifiedAt !== info.modifiedAt;
        const at = note.inPoint ?? note.time;
        const where = note.inPoint !== null ? `${short(at)} → ${short(note.outPoint ?? at)}` : short(at);
        const frame = !stale && frames?.length ? frames.reduce((nearest, candidate) =>
          Math.abs(candidate.time - at) < Math.abs(nearest.time - at) ? candidate : nearest) : undefined;
        return <View key={note.id} style={{ flexDirection: "row", alignItems: "center", borderRadius: 10, borderWidth: 1, overflow: "hidden",
          borderColor: stale ? kit(theme).tone("warning").line : kit(theme).c.lineSoft, backgroundColor: kit(theme).c.raised,
          borderLeftWidth: 3, borderLeftColor: stale ? kit(theme).tone("warning").solid : note.inPoint !== null ? colors.accent : kit(theme).c.line }}>
          <Pressable accessibilityRole="button" accessibilityLabel={where + " · " + note.text} onPress={() => onJump(note)}
            style={state => [{ flex: 1, minWidth: 0, minHeight: 60, flexDirection: "row", alignItems: "flex-start",
              paddingVertical: 10, paddingHorizontal: 10, gap: 10,
              backgroundColor: state.pressed ? kit(theme).c.press : (state as { hovered?: boolean }).hovered ? kit(theme).c.hover : "transparent" }, motion()]}>
            <View style={{ width: 56, height: 36, borderRadius: 6, overflow: "hidden", alignItems: "center",
              justifyContent: "center", backgroundColor: kit(theme).c.well, borderWidth: 1, borderColor: kit(theme).c.lineSoft }} aria-hidden>
              {frame ? <Image source={{ uri: frame.uri }} resizeMode="cover" style={{ width: "100%", height: "100%" }} /> :
                <Icon name={info.hasVideo ? "Film" : "AudioLines"} size={16} color={colors.foregroundMuted} />}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6, rowGap: 3 }}>
                <View style={{ paddingHorizontal: 6, height: 18, borderRadius: 5, justifyContent: "center", backgroundColor: kit(theme).tone("accent").soft }}>
                  <Text style={[mono(), { color: kit(theme).tone("accent").fg, fontSize: 11, fontWeight: "600" }]}>{where}</Text>
                </View>
                <Text style={{ color: kit(theme).c.faint, fontSize: 11 }}>{timeAgo(note.createdAt, locale)}</Text>
                {stale && <KitBadge theme={theme} size="xs" tone="warning" icon="History" label={t("notes.stale")} />}
              </View>
              <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 19 }} numberOfLines={4}>{note.text}</Text>
              {(note.agentTitle || note.framePath) && <Text numberOfLines={1} style={{ color: kit(theme).c.muted, fontSize: 11 }}>
                {[note.agentTitle, note.framePath && t("notes.withFrame")].filter(Boolean).join(" · ")}
              </Text>}
            </View>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t("notes.delete")}
            onPress={() => { void remove({ path: info.path, id: note.id })
              .then(() => queryClient.invalidateQueries({ queryKey: ["media-studio", "notes", info.path] }))
              .catch(error => toast.error(error instanceof Error ? error.message : String(error))); }}
            style={(state) => [{ width: 40, alignSelf: "stretch", alignItems: "center", justifyContent: "center",
              backgroundColor: state.pressed ? kit(theme).tone("danger").soft : (state as { hovered?: boolean }).hovered ? kit(theme).c.hover : "transparent" }, motion()]}>
            <Icon name="Trash2" size={14} color={kit(theme).c.faint} />
          </Pressable>
        </View>;
      })}
    </View>
  );
}
