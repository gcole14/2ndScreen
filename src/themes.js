// Deck themes. "default" is styles.css as-is; every other theme is a
// themes/<id>.css file (linked in index.html) that overrides the variables on
// :root[data-theme="<id>"]. The choice is saved as "theme" in config.json.
// `preview` is used by the picker in Settings.
export const THEMES = [
  {
    id: "default",
    name: "Default",
    description: "The original 2ndScreen look: bold coloured buttons on near-black.",
    preview: {
      bg: "#0d0e12", panel: "#15161c", line: "#262833", text: "#f3f4f7", muted: "#8a8e9b",
      key: "linear-gradient(180deg, rgb(255 255 255 / .16), transparent 55%), #5865F2",
      key2: "linear-gradient(180deg, rgb(255 255 255 / .16), transparent 55%), #1E8E3E",
      tab: "#f3f4f7", tabFg: "#0d0e12", radius: 8, font: '"Segoe UI Variable Display", "Segoe UI", sans-serif', weight: 700,
    },
  },
  {
    id: "pond",
    name: "Pond",
    description: "Calm dusk gradient, book-serif type, charcoal tiles, a frosted widget panel, lavender for selected and lime for on.",
    preview: {
      bg: "linear-gradient(180deg, #1c2233, #3b4252 55%, #7a5450)", panel: "rgb(22 22 26 / .35)", line: "rgb(255 255 255 / .08)",
      text: "#f4f2ee", muted: "#9a9a9a",
      key: "linear-gradient(150deg, rgb(88 101 242 / .38), transparent 58%), #1e1e1e",
      key2: "linear-gradient(150deg, #34481f, #1f3a1a 70%)",
      tab: "#d4ccf5", tabFg: "#262038", radius: 10,
      font: '"Newsreader", "Sitka Heading", "Sitka Text", Georgia, serif', weight: 400,
    },
  },
];
