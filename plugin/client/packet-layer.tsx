/**
 * Live 60fps canvas telemetry overlay:
 * - Animated envelope packets riding exact Master dispatch & Sub-tree wires
 * - Curved "飞信" (flying-letter) arcs entering from / exiting toward viewport edges for off-canvas traffic
 * - Trailing comet dots + target arrival ripples + subtle luminous flow pulses along actively running links
 *
 * Pure cross-platform React Native (zero DOM APIs outside `web.ts` helpers).
 */

import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  defaultPacketLabel,
  easeInOutCubic,
  orthogonalWirePoints,
  resolvePacketRoute,
  samplePacketTrajectory,
  samplePolyline,
  type PacketTrajectory,
} from "../shared/canvas-activity";
import type { CanvasPacketEvent, CanvasPacketKind } from "../shared/contracts";
import type { CanvasLayout, Rect, VisualLink } from "../shared/layout";
import { useLang } from "./i18n";
import { mixColor, withAlpha } from "./theme-tokens";
import { webShadow } from "./web";

const MAX_CONCURRENT_PACKETS = 16;
const WIRE_FLIGHT_MS = 1350;
const FEIXIN_FLIGHT_MS = 1600;
const RIPPLE_MS = 420;
const PULSE_PERIOD_MS = 2400;

export interface ActivePacketFlight {
  packet: CanvasPacketEvent;
  route: PacketTrajectory;
  startedAt: number;
  flightMs: number;
  totalMs: number;
}

function packetVisualStyle(kind: CanvasPacketKind, theme: PluginTheme): { color: string; icon: string; isFeixin: boolean } {
  const c = theme.colors;
  const violet = mixColor(c.accent, c.statusDanger, 0.42);
  switch (kind) {
    case "dispatch":
      return { color: c.accent, icon: "Send", isFeixin: false };
    case "message":
      return { color: c.accent, icon: "Mail", isFeixin: false };
    case "sub_done":
      return { color: c.statusSuccess, icon: "Check", isFeixin: false };
    case "sub_error":
      return { color: c.statusDanger, icon: "AlertTriangle", isFeixin: false };
    case "permission":
      return { color: c.statusWarning, icon: "AlertTriangle", isFeixin: false };
    case "external_in":
      return { color: mixColor(c.accent, c.statusSuccess, 0.3), icon: "Mail", isFeixin: true };
    case "external_out":
      return { color: violet, icon: "Send", isFeixin: true };
  }
}

export const PacketOverlayLayer = memo(function PacketOverlayLayer({
  theme,
  layout,
  links,
  incomingPackets,
  showWires,
  getViewportWorldRect,
  onActiveLinkIdsChange,
}: {
  theme: PluginTheme;
  layout: CanvasLayout;
  links: VisualLink[];
  incomingPackets: readonly CanvasPacketEvent[];
  showWires: boolean;
  getViewportWorldRect(): Rect | null;
  onActiveLinkIdsChange?(linkIds: string[]): void;
}) {
  const c = theme.colors;
  const { isZh } = useLang();
  const [flights, setFlights] = useState<ActivePacketFlight[]>([]);
  const [now, setNow] = useState<number>(() => Date.now());
  const seenIds = useRef<Set<string>>(new Set());
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const linksRef = useRef(links);
  linksRef.current = links;
  const getVpRef = useRef(getViewportWorldRect);
  getVpRef.current = getViewportWorldRect;
  const onActiveLinksRef = useRef(onActiveLinkIdsChange);
  onActiveLinksRef.current = onActiveLinkIdsChange;
  const lastActiveLinkKeyRef = useRef("");

  // Notify parent when the set of links currently carrying a live flying Packet changes (for wire illumination).
  useEffect(() => {
    const ids = Array.from(
      new Set(
        flights
          .map((f) => (f.route.mode === "polyline" ? f.route.linkId : undefined))
          .filter((id): id is string => Boolean(id)),
      ),
    ).sort();
    const key = ids.join("|");
    if (key !== lastActiveLinkKeyRef.current) {
      lastActiveLinkKeyRef.current = key;
      onActiveLinksRef.current?.(ids);
    }
  }, [flights]);

  // Enqueue newly arrived server packet events into active animated flights
  useEffect(() => {
    if (!incomingPackets.length) return;
    const added: ActivePacketFlight[] = [];
    const ts = Date.now();
    for (const pkt of incomingPackets) {
      if (seenIds.current.has(pkt.id)) continue;
      seenIds.current.add(pkt.id);
      if (seenIds.current.size > 200) {
        const oldest = seenIds.current.values().next().value;
        if (oldest) seenIds.current.delete(oldest);
      }
      const route = resolvePacketRoute(pkt, layoutRef.current, getVpRef.current(), linksRef.current);
      if (!route) continue;
      const flightMs = route.isFeixin ? FEIXIN_FLIGHT_MS : WIRE_FLIGHT_MS;
      const totalMs = flightMs + (route.arrivalPoint ? RIPPLE_MS : 120);
      added.push({ packet: pkt, route, startedAt: ts, flightMs, totalMs });
    }
    if (!added.length) return;
    setFlights((prev) => [...prev, ...added].slice(-MAX_CONCURRENT_PACKETS));
    setNow(ts);
  }, [incomingPackets]);

  const activeRunningLinks = useMemo(
    () => (showWires ? links.filter((l) => l.kind === "dispatch" && l.active) : []),
    [links, showWires],
  );

  const shouldAnimate = flights.length > 0 || activeRunningLinks.length > 0;

  // Single lightweight 60fps animation clock — stops completely when idle (0% CPU when nothing is flying or running).
  useEffect(() => {
    if (!shouldAnimate) return;
    let rafId = 0;
    let mounted = true;
    const tick = () => {
      if (!mounted) return;
      const current = Date.now();
      setNow(current);
      setFlights((prev) => {
        if (!prev.length) return prev;
        const alive = prev.filter((f) => current - f.startedAt < f.totalMs);
        return alive.length === prev.length ? prev : alive;
      });
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      mounted = false;
      cancelAnimationFrame(rafId);
    };
  }, [shouldAnimate]);

  if (!shouldAnimate) return null;

  return (
    <View
      pointerEvents="none"
      testID="infinipanel-ui-chrome"
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        overflow: "visible",
        zIndex: 48,
      }}
    >
      {/* 1. Subtle luminous pulses gliding along actively running Master -> Workspace bus wires */}
      {activeRunningLinks.map((link, idx) => {
        const pts = link.points && link.points.length >= 2 ? link.points : orthogonalWirePoints(link.from, link.to);
        const phase = ((now + idx * 540) % PULSE_PERIOD_MS) / PULSE_PERIOD_MS;
        const pos = samplePolyline(pts, phase);
        const edgeFade = phase < 0.08 ? phase / 0.08 : phase > 0.9 ? (1 - phase) / 0.1 : 1;
        const pulseColor = link.tone === "need" ? c.statusWarning : link.tone === "fail" ? c.statusDanger : c.accent;
        return (
          <View
            key={`pulse:${link.id}`}
            style={{
              position: "absolute",
              left: pos.x - 7,
              top: pos.y - 7,
              width: 14,
              height: 14,
              borderRadius: 7,
              backgroundColor: withAlpha(pulseColor, 0.22 * edgeFade),
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: withAlpha(pulseColor, 0.92 * edgeFade),
              }}
            />
          </View>
        );
      })}

      {/* 2. Live flying envelope packets & curved 飞信 arcs */}
      {flights.map((flight) => {
        const elapsed = Math.max(0, now - flight.startedAt);
        const rawT = Math.min(1, elapsed / flight.flightMs);
        const easedT = easeInOutCubic(rawT);
        const style = packetVisualStyle(flight.packet.kind, theme);
        const label = flight.packet.label?.trim() || defaultPacketLabel(flight.packet.kind, isZh);
        const inFlight = elapsed <= flight.flightMs;
        const pt = samplePacketTrajectory(flight.route, easedT);

        // Smooth fade-in at launch and fade-out at arrival / exit
        const flightOpacity = !inFlight
          ? 0
          : rawT < 0.08
            ? rawT / 0.08
            : rawT > 0.88
              ? Math.max(0, (1 - rawT) / 0.12)
              : 1;

        // Subtle aerodynamic tilt on curved 飞信 (clamped so text stays easily readable)
        const deg = flight.route.isFeixin
          ? Math.max(-14, Math.min(14, (pt.angleRad * 180) / Math.PI * 0.22))
          : 0;

        // Arrival ripple once packet reaches an on-canvas target
        const rippleElapsed = elapsed - flight.flightMs * 0.9;
        const showRipple = Boolean(flight.route.arrivalPoint && rippleElapsed >= 0 && rippleElapsed <= RIPPLE_MS);
        const rippleP = showRipple ? Math.min(1, rippleElapsed / RIPPLE_MS) : 0;
        const rippleSize = 14 + rippleP * 40;

        // Ghost trail beads behind the moving packet
        const trailOffsets = [0.045, 0.09, 0.145, 0.205];

        return (
          <View key={flight.packet.id} style={{ position: "absolute", left: 0, top: 0, overflow: "visible" }}>
            {/* Dotted arc guide preview for 飞信 flights so the curved trajectory reads immediately */}
            {flight.route.isFeixin && flightOpacity > 0.05
              ? [0.15, 0.3, 0.45, 0.6, 0.75, 0.9].map((gt) => {
                  const gp = samplePacketTrajectory(flight.route, gt);
                  return (
                    <View
                      key={gt}
                      style={{
                        position: "absolute",
                        left: gp.x - 2,
                        top: gp.y - 2,
                        width: 4,
                        height: 4,
                        borderRadius: 2,
                        backgroundColor: withAlpha(style.color, 0.22 * flightOpacity),
                      }}
                    />
                  );
                })
              : null}

            {/* Comet trail beads */}
            {inFlight
              ? trailOffsets.map((offset, idx) => {
                  const tt = easedT - offset;
                  if (tt <= 0.01) return null;
                  const tp = samplePacketTrajectory(flight.route, tt);
                  const sz = Math.max(3, 7 - idx * 1.15);
                  const op = (0.58 - idx * 0.13) * flightOpacity;
                  return (
                    <View
                      key={offset}
                      style={{
                        position: "absolute",
                        left: tp.x - sz / 2,
                        top: tp.y - sz / 2,
                        width: sz,
                        height: sz,
                        borderRadius: sz / 2,
                        backgroundColor: withAlpha(style.color, op),
                      }}
                    />
                  );
                })
              : null}

            {/* Flying Envelope / 飞信 Pill */}
            {inFlight && flightOpacity > 0.01 ? (
              <View
                style={[
                  {
                    position: "absolute",
                    left: pt.x - 42,
                    top: pt.y - 14,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingLeft: 5,
                    paddingRight: 9,
                    paddingVertical: 4,
                    borderRadius: 999,
                    borderWidth: 1.5,
                    borderStyle: flight.route.isFeixin ? "dashed" : "solid",
                    borderColor: withAlpha(style.color, 0.9),
                    backgroundColor: mixColor(c.surface1, style.color, 0.16),
                    opacity: flightOpacity,
                    transform: deg ? [{ rotate: `${deg.toFixed(1)}deg` }] : undefined,
                  },
                  webShadow("md"),
                ]}
              >
                <View
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: 9,
                    backgroundColor: style.color,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Icon name={style.icon} size={10.5} color={c.accentForeground} />
                </View>
                <Text
                  numberOfLines={1}
                  style={{
                    color: c.foreground,
                    fontSize: 10.5,
                    fontWeight: "600",
                    maxWidth: 112,
                  }}
                >
                  {label}
                </Text>
              </View>
            ) : null}

            {/* Destination arrival ripple */}
            {showRipple && flight.route.arrivalPoint ? (
              <View
                style={{
                  position: "absolute",
                  left: flight.route.arrivalPoint.x - rippleSize / 2,
                  top: flight.route.arrivalPoint.y - rippleSize / 2,
                  width: rippleSize,
                  height: rippleSize,
                  borderRadius: rippleSize / 2,
                  borderWidth: 2,
                  borderColor: withAlpha(style.color, (1 - rippleP) * 0.85),
                  backgroundColor: withAlpha(style.color, (1 - rippleP) * 0.14),
                }}
              />
            ) : null}
          </View>
        );
      })}
    </View>
  );
});
