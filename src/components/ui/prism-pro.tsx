"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import "./prism-pro.css";

export interface PrismProProps {
  /** Parallax intensity: 0-1 */
  parallaxStrength?: number;
  /** Color saturation: 0-1 */
  saturation?: number;
  /** Depth effect: 0-1 */
  depth?: number;
  /** Animation speed: 0-1 */
  speed?: number;
  /** Primary hue offset in degrees */
  hueOffset?: number;
  /** Fixed or scroll background */
  fixed?: boolean;
}

export function PrismPro({
  parallaxStrength = 0.5,
  saturation = 0.8,
  depth = 0.75,
  speed = 0.3,
  hueOffset = 0,
  fixed = true,
}: PrismProProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mouseRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onMouseMove = (e: MouseEvent) => {
      mouseRef.current = {
        x: (e.clientX / window.innerWidth - 0.5) * 2,
        y: (e.clientY / window.innerHeight - 0.5) * 2,
      };

      const layers = container.querySelectorAll("[data-parallax]");
      layers.forEach((layer) => {
        const factor = parseFloat(layer.getAttribute("data-parallax") || "0");
        const x = mouseRef.current.x * factor * parallaxStrength * 12;
        const y = mouseRef.current.y * factor * parallaxStrength * 12;
        (layer as HTMLElement).style.transform = `translateX(${x}px) translateY(${y}px)`;
      });
    };

    window.addEventListener("mousemove", onMouseMove);
    return () => window.removeEventListener("mousemove", onMouseMove);
  }, [parallaxStrength]);

  const style = {
    "--prism-sat": saturation,
    "--prism-depth": depth,
    "--prism-speed": speed,
    "--prism-hue": `${hueOffset}deg`,
    "--prism-fixed": fixed ? "fixed" : "absolute",
  } as CSSProperties;

  return (
    <div
      className="prism-pro-container"
      ref={containerRef}
      style={style}
      aria-hidden="true"
    >
      {/* Depth layers: far to near */}
      <div className="prism-pro-layer prism-pro-layer-far" data-parallax="0.1" />
      <div className="prism-pro-layer prism-pro-layer-mid" data-parallax="0.35" />
      <div className="prism-pro-layer prism-pro-layer-near" data-parallax="0.6" />
      <div className="prism-pro-layer prism-pro-layer-focus" data-parallax="0.85" />

      {/* Crystalline geometry */}
      <div className="prism-pro-geometry">
        <div className="prism-pro-facet prism-pro-facet-1" />
        <div className="prism-pro-facet prism-pro-facet-2" />
        <div className="prism-pro-facet prism-pro-facet-3" />
      </div>

      {/* Ambient glow */}
      <div className="prism-pro-glow prism-pro-glow-primary" />
      <div className="prism-pro-glow prism-pro-glow-secondary" />
    </div>
  );
}

export default PrismPro;
