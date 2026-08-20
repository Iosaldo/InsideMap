"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import Prism from "@/components/ui/prism";
import {
  PERSONALITIES,
  type PersonalityName,
} from "@/components/landing/prism-personalities";

/**
 * The fixed 3D backdrop for the marketing page, and the machinery that gives it
 * a different personality in every section.
 *
 * One WebGL context is mounted once, pinned to the viewport, and never
 * remounted. Sections declare which personality they want by wrapping
 * themselves in `<PrismScene>`; the stage picks whichever scene owns the
 * reader's sightline and hands its numbers to the crystal, which eases to them
 * over about a second. Nothing cuts, nothing reloads, and scrolling back up
 * plays the whole thing in reverse.
 *
 * Layering, from the back: the page's deep-field colour on <body>, the canvas,
 * a scrim that buys back text contrast, then the content. The canvas is inert —
 * `pointer-events: none` throughout — so it never intercepts a click.
 */

type Register = (el: HTMLElement, name: PersonalityName) => () => void;

const StageContext = createContext<Register | null>(null);

export function PrismScene({
  personality,
  children,
}: {
  personality: PersonalityName;
  children: React.ReactNode;
}) {
  const register = useContext(StageContext);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!register || !ref.current) return;
    return register(ref.current, personality);
  }, [register, personality]);

  return <div ref={ref}>{children}</div>;
}

export function PrismStage({
  children,
  /** The editorial scene marker in the bottom corner. */
  marker = true,
}: {
  children: React.ReactNode;
  marker?: boolean;
}) {
  const scenes = useRef<{ el: HTMLElement; name: PersonalityName }[]>([]);
  const [active, setActive] = useState<PersonalityName>("beacon");

  const register = useCallback<Register>((el, name) => {
    const entry = { el, name };
    scenes.current.push(entry);
    return () => {
      scenes.current = scenes.current.filter((s) => s !== entry);
    };
  }, []);

  useEffect(() => {
    let queued = 0;

    // Whichever scene crosses the sightline wins. The line sits above centre
    // because a reader is looking at the top third of what they just scrolled
    // to, not the middle of it — pick from the centre and every transition
    // fires a beat late.
    const pick = () => {
      queued = 0;
      const line = window.innerHeight * 0.42;
      let best: PersonalityName | null = null;
      let bestDistance = Infinity;

      for (const scene of scenes.current) {
        const rect = scene.el.getBoundingClientRect();
        if (rect.top <= line && rect.bottom >= line) {
          best = scene.name;
          break;
        }
        const distance = rect.top > line ? rect.top - line : line - rect.bottom;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = scene.name;
        }
      }

      if (best) setActive((prev) => (prev === best ? prev : best));
    };

    const onScroll = () => {
      if (!queued) queued = requestAnimationFrame(pick);
    };

    pick();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      if (queued) cancelAnimationFrame(queued);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  const scene = PERSONALITIES[active];

  return (
    <StageContext.Provider value={register}>
      <div
        aria-hidden
        className="prism-stage"
        style={{ "--scene-hue": scene.prism.hueShift ?? 186 } as CSSProperties}
      >
        {/* Painted atmosphere, always present. It carries the personality on
            its own where WebGL is unavailable or refused, and sits behind the
            crystal as depth everywhere else — so the page is never flat, and
            never depends on a GPU to make its point. */}
        <div className="prism-stage-aurora" />
        <div
          className="prism-stage-crystal"
          style={{
            transform: `translate3d(${scene.at.x}vw, ${scene.at.y}vh, 0)`,
          }}
        >
          <Prism {...scene.prism} transition={1.15} resolution={0.8} />
        </div>
        <div className="prism-stage-scrim" />
      </div>

      {children}

      {marker ? <SceneMarker name={active} /> : null}
    </StageContext.Provider>
  );
}

/**
 * A small editorial marker, bottom-left: the ordinal, the personality's name
 * and its one line. It turns an ambient background into something the reader
 * can name, which is the difference between decoration and a story.
 */
function SceneMarker({ name }: { name: PersonalityName }) {
  const scene = PERSONALITIES[name];
  return (
    <div aria-hidden className="prism-marker">
      <span className="prism-marker-index">{scene.index}</span>
      <span className="prism-marker-rule" />
      {/* Keyed so each scene's line fades in on its own rather than
          cross-dissolving mid-word. */}
      <span key={name} className="prism-marker-text">
        <b>{scene.label}</b>
        <i>{scene.caption}</i>
      </span>
    </div>
  );
}
