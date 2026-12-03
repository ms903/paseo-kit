import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const output = process.argv[2];
if (!output) throw new Error("Usage: node scripts/build-plugin-registry.mjs <output-directory> [--github] (otherwise reads release JSONL from stdin)");

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

const publishedTag = /^([a-z0-9]+(?:-[a-z0-9]+)*)-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
async function* releaseRecords() {
  if (process.argv[3] !== "--github") {
    for await (const line of createInterface({ input: process.stdin })) {
      if (line.trim()) yield JSON.parse(line);
    }
    return;
  }

  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository) throw new Error("--github requires GITHUB_REPOSITORY");
  const headers = { Accept: "application/vnd.github+json" };
  if (process.env.GH_TOKEN) headers.Authorization = `Bearer ${process.env.GH_TOKEN}`;
  // The releases collection can lag behind a published tag. Check each plugin's
  // newest tags directly, including on delayed publish and unpublish events.
  const resolved = new Set();
  for (const tag of git("tag", "--list", "--sort=-version:refname").trim().split("\n")) {
    const match = publishedTag.exec(tag);
    if (!match || resolved.has(match[1])) continue;
    const response = await fetch(`https://api.github.com/repos/${repository}/releases/tags/${tag}`, { headers });
    if (response.status === 404) continue;
    if (!response.ok) throw new Error(`Cannot resolve release ${tag}: HTTP ${response.status}`);
    const release = await response.json();
    if (release.tag_name !== tag || typeof release.draft !== "boolean" || typeof release.prerelease !== "boolean") {
      throw new Error(`Invalid release metadata for ${tag}`);
    }
    if (release.draft || release.prerelease) continue;
    resolved.add(match[1]);
    yield { tagName: tag, publishedAt: release.published_at };
  }
}

function compareVersion(left, right) {
  const index = left.findIndex((part, index) => part !== right[index]);
  if (index < 0) return 0;
  return left[index] < right[index] ? -1 : 1;
}

const latest = new Map();
for await (const release of releaseRecords()) {
  const match = publishedTag.exec(release.tagName);
  if (!match || release.isDraft || release.isPrerelease) continue;
  if (typeof release.publishedAt !== "string" || !Number.isFinite(Date.parse(release.publishedAt))) {
    throw new Error(`Missing publication time for ${release.tagName}`);
  }
  const [, id, ...numbers] = match;
  const version = numbers.map(BigInt);
  const previous = latest.get(id);
  if (previous && compareVersion(version, previous.version) <= 0) continue;
  latest.set(id, { tag: release.tagName, version, versionText: numbers.join("."), publishedAt: release.publishedAt });
}
if (latest.size === 0) throw new Error("No stable plugin releases found");

const root = git("rev-parse", "--show-toplevel").trim();
const project = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const repo = new URL(project.repository.url.replace(/^git\+/, ""));
const repoPath = repo.pathname.replace(/^\//, "").replace(/\.git$/, "");
if (repo.origin !== "https://github.com" || !/^[a-z\d]+(?:-[a-z\d]+)*\/[a-z\d_.-]+$/i.test(repoPath)) {
  throw new Error("The registry needs the Kit's GitHub repository URL from package.json");
}
const [owner] = repoPath.toLowerCase().split("/");
const repository = `${repo.origin}/${repoPath}`;
const raw = `https://raw.githubusercontent.com/${repoPath}`;
const registry = { name: "Paseo Kit", url: `${raw}/plugin-registry` };
const sections = [
  { slug: "sessions", label: "Sessions", ids: ["heartbeat-status", "tab-recovery"] },
  { slug: "antigravity", label: "Antigravity", ids: ["antigravity-accounts", "antigravity-artifacts"] },
  { slug: "monitoring", label: "Usage & monitoring", ids: ["ccusage-stats", "colab-status", "host-monitor"] },
  { slug: "files-media", label: "Files & media", ids: ["file-download", "media-studio"] },
  { slug: "reading", label: "Reading", ids: ["paseo-latex-companion"] },
  { slug: "utilities", label: "Utilities", ids: [] },
];
const replacements = new Map([
  ["tab-recovery", { id: "heartbeat-status", since: [0n, 3n, 0n] }],
  ["antigravity-artifacts", { id: "antigravity-accounts", since: [0n, 6n, 0n] }],
]);
function discoverable(id) {
  const replacement = replacements.get(id);
  const survivor = replacement && latest.get(replacement.id);
  return !survivor || compareVersion(survivor.version, replacement.since) < 0;
}

const listings = [];
for (const [id, release] of [...latest].sort(([a], [b]) => a.localeCompare(b))) {
  const commit = git("rev-parse", "--verify", `refs/tags/${release.tag}^{commit}`).trim();
  const pluginPath = `plugins/${id}`;
  const manifest = JSON.parse(git("show", `${commit}:${pluginPath}/paseo-plugin.json`));
  const pkg = JSON.parse(git("show", `${commit}:${pluginPath}/package.json`));
  if (manifest.id !== id || pkg.version !== release.versionText) {
    throw new Error(`Published tag ${release.tag} does not match its plugin ID and version`);
  }
  const description = manifest.description || pkg.description;
  if (typeof description !== "string" || !description.trim()) throw new Error(`Missing description for ${id}`);

  function assetUrl(asset) {
    if (asset.startsWith("https://")) return new URL(asset).href;
    const parts = asset.split("/");
    if (parts.some((part) => !part || part === "." || part === ".." || /[\\:]/.test(part))) {
      throw new Error(`Invalid asset path for ${id}: ${asset}`);
    }
    git("cat-file", "-e", `${commit}:${pluginPath}/${asset}`);
    return `${raw}/${commit}/${pluginPath}/${parts.map(encodeURIComponent).join("/")}`;
  }

  const listing = {
    id: `${owner}/${id}`,
    name: manifest.name || id,
    description,
    ...(manifest.translations ? { translations: manifest.translations } : {}),
    ...(pkg.license ? { license: pkg.license } : {}),
    categories: [sections.find(section => section.ids.includes(id))?.slug ?? "utilities"],
    author: { github: owner },
    repository: { url: repository, commit },
    artifact: { kind: "git", remote: `${repository}.git`, commit, pluginPath },
    ...(manifest.icon ? { icon: assetUrl(manifest.icon) } : {}),
    media: (manifest.media ?? []).map(assetUrl),
    submittedAt: release.publishedAt,
    reviewedAt: release.publishedAt,
    updatedAt: release.publishedAt,
    publishedAt: release.publishedAt,
  };
  const readme = `${description}\n\nVersion ${release.versionText}. [Plugin documentation](${repository}/tree/${commit}/${pluginPath})`;
  listings.push({ listing, readme, discoverable: discoverable(id) });
}

const destination = resolve(output);
await mkdir(join(destination, "plugins", owner), { recursive: true });
const write = (file, content) => writeFile(join(destination, file), JSON.stringify(content, null, 2) + "\n");
for (const { listing, readme } of listings) await write(`plugins/${listing.id}.json`, { ...listing, readme });
// The updater reads per-ID detail documents directly, including ones retired from discovery.
const active = listings.filter(item => item.discoverable).map(item => item.listing);
const categories = sections.filter(section => active.some(item => item.categories.includes(section.slug)))
  .map(({ slug, label }) => ({ slug, label }));
await write("index.json", {
  schemaVersion: 1,
  registry,
  categories,
  plugins: active,
  featured: [],
  generatedAt: new Date(Math.max(...listings.map(({ listing }) => Date.parse(listing.publishedAt)))).toISOString(),
});
console.log(`Built registry for ${active.length} discoverable plugins and ${listings.length} update sources`);
