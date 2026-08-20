import type { PrismProps } from "@/components/ui/prism";

/**
 * The crystal's eight personalities.
 *
 * The landing page makes an argument in eight moves — a signal in the dark, an
 * operation under strain, structure imposed, a detection, compounding value,
 * a connected estate, custody, a decision — and the background crystal plays
 * each one. It is the same object throughout, never a slideshow: only its
 * proportion, palette, spin and composure change, so the reader reads *one*
 * thing changing state, which is exactly the product's claim.
 *
 * `at` moves the crystal around the frame in viewport units, so the composition
 * is never the same twice, and copy-heavy scenes can push it out to an edge.
 */

export type PersonalityName =
  | "beacon"
  | "strain"
  | "lattice"
  | "signal"
  | "compound"
  | "estate"
  | "custody"
  | "ignite";

export interface Personality {
  /** Ordinal shown by the scene marker. */
  index: string;
  /** Display name, and the one-line reason this scene exists. */
  label: string;
  caption: string;
  /** Crystal placement, in percentages of the viewport. */
  at: { x: number; y: number };
  /** Everything else is handed straight to the shader. */
  prism: PrismProps;
}

const BRAND_TEAL = 186;

export const PERSONALITIES: Record<PersonalityName, Personality> = {
  /* The signal, alone in the dark. Tall, slow, unhurried, dead centre — the
     one moment on the page where the crystal is allowed to be the subject. */
  beacon: {
    index: "01",
    label: "Beacon",
    caption: "One signal, held steady",
    at: { x: 0, y: -4 },
    prism: {
      animationType: "hover",
      timeScale: 0.34,
      height: 4.4,
      baseWidth: 4.2,
      scale: 3.5,
      hueShift: BRAND_TEAL,
      colorFrequency: 0.9,
      saturation: 0.72,
      glow: 1.15,
      noise: 0.05,
      twist: 0,
      split: 0,
      bevel: 0.02,
    },
  },

  /* The operation under load. Fast, off-axis, twisted against itself, grainy,
     and pushed off-centre so it feels like it is escaping the frame. */
  strain: {
    index: "02",
    label: "Strain",
    caption: "Work drifting out of shape",
    at: { x: -22, y: 6 },
    prism: {
      animationType: "3drotate",
      timeScale: 1.35,
      height: 3.9,
      baseWidth: 6.4,
      scale: 3.3,
      hueShift: 24,
      colorFrequency: 1.9,
      saturation: 0.92,
      glow: 0.55,
      noise: 0.3,
      twist: 0.9,
      split: 0.25,
      bevel: 0,
    },
  },

  /* Structure imposed. The twist unwinds, the mirror closes into a perfect
     bipyramid, the spin settles onto a single axis. Order, visibly arriving. */
  lattice: {
    index: "03",
    label: "Lattice",
    caption: "The map the work actually follows",
    at: { x: 24, y: 0 },
    prism: {
      animationType: "rotate",
      timeScale: 0.42,
      height: 4.6,
      baseWidth: 5.2,
      scale: 3.2,
      hueShift: 198,
      colorFrequency: 1.1,
      saturation: 0.6,
      glow: 0.8,
      noise: 0.04,
      twist: 0,
      split: 1,
      bevel: 0,
    },
  },

  /* Detection. Tight banding, a hot halo and the quickest tumble on the page:
     this is the scene where something is found. */
  signal: {
    index: "04",
    label: "Signal",
    caption: "Risk, while it is still cheap",
    at: { x: -18, y: -2 },
    prism: {
      animationType: "3drotate",
      timeScale: 0.95,
      height: 4.4,
      baseWidth: 4.6,
      scale: 3.3,
      hueShift: 166,
      colorFrequency: 2.6,
      saturation: 0.95,
      glow: 1.45,
      noise: 0.09,
      twist: 0.35,
      split: 0.8,
      bevel: 0,
    },
  },

  /* Compounding value. The tallest silhouette, warm, climbing, low chaos. */
  compound: {
    index: "05",
    label: "Compound",
    caption: "Value that accrues",
    at: { x: 22, y: 4 },
    prism: {
      animationType: "rotate",
      timeScale: 0.3,
      height: 6.2,
      baseWidth: 3.4,
      scale: 3.0,
      hueShift: 38,
      colorFrequency: 0.8,
      saturation: 0.55,
      glow: 1.1,
      noise: 0.05,
      twist: 0.18,
      split: 0,
      bevel: 0.03,
    },
  },

  /* The connected estate. Wide, flat, low-chroma and far back: infrastructure
     is supposed to be the thing you stop noticing. */
  estate: {
    index: "06",
    label: "Estate",
    caption: "Every system, one surface",
    at: { x: 0, y: 10 },
    prism: {
      animationType: "rotate",
      timeScale: 0.22,
      height: 2.6,
      baseWidth: 11.0,
      scale: 3.4,
      hueShift: 228,
      colorFrequency: 1.3,
      saturation: 0.45,
      glow: 0.6,
      noise: 0.03,
      twist: 0,
      split: 1,
      bevel: 0.05,
    },
  },

  /* Custody. Almost still, softened at every edge, and the dimmest scene on
     the page. Trust is the one section that should not move. */
  custody: {
    index: "07",
    label: "Custody",
    caption: "Held under control",
    at: { x: -20, y: 0 },
    prism: {
      animationType: "rotate",
      timeScale: 0.12,
      height: 4.2,
      baseWidth: 4.8,
      scale: 3.0,
      hueShift: 264,
      colorFrequency: 0.7,
      saturation: 0.4,
      glow: 0.45,
      noise: 0.02,
      twist: 0,
      split: 1,
      bevel: 0.14,
    },
  },

  /* The decision. Back to brand teal, brightest halo of the eight, and a
     forward lean — the visual equivalent of the button underneath it. */
  ignite: {
    index: "08",
    label: "Ignite",
    caption: "Test the change before you make it",
    at: { x: 0, y: 6 },
    prism: {
      animationType: "3drotate",
      timeScale: 0.7,
      height: 4.6,
      baseWidth: 4.4,
      scale: 3.6,
      hueShift: BRAND_TEAL,
      colorFrequency: 1.5,
      saturation: 0.85,
      glow: 1.7,
      noise: 0.06,
      twist: 0.5,
      split: 1,
      bevel: 0,
    },
  },
};

export const PERSONALITY_ORDER: PersonalityName[] = [
  "beacon",
  "strain",
  "lattice",
  "signal",
  "compound",
  "estate",
  "custody",
  "ignite",
];
