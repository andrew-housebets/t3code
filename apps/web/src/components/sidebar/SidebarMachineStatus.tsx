/* oxlint-disable shadcn/no-arbitrary-values -- This fork matches a pixel-measured reference sidebar, so these files use sizes off the design scale on purpose. */
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { memo, type CSSProperties } from "react";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { useEnvironmentIdentities } from "~/state/environments";
import { useEnvironmentPresentation } from "~/state/presentation";
import { connectionPhaseDotClassName } from "../ConnectionStatusDot";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";

// Names show only while the row has room for all of them: below that width the clamp collapses
// every name at once, leaving the dots, rather than truncating each to a stub.
const LABEL_STYLE = {
  maxWidth: "max(0px, calc((100cqw - var(--machine-names-width)) * 9999))",
} satisfies CSSProperties;

function SidebarMachineDot(props: {
  environmentId: EnvironmentId;
  label: string;
  onOpen: () => void;
}) {
  const gt = useGT();
  const { presentation } = useEnvironmentPresentation(props.environmentId);
  const phase = presentation?.connection.phase ?? null;
  const state =
    phase === "connected"
      ? gt({ context: "machine connection status" })`Connected`
      : phase === "connecting"
        ? gt`Connecting`
        : phase === "reconnecting"
          ? gt`Reconnecting`
          : phase === "error"
            ? gt({ context: "machine connection status" })`Connection failed`
            : phase === "unsupported"
              ? gt({ context: "machine connection status" })`Needs an update`
              : gt`Offline`;
  const label = gt`${{ machine: props.label }}: ${{ state }}`;
  return (
    <SharedTooltipTrigger
      side="top"
      label={label}
      render={
        <button
          type="button"
          aria-label={label}
          data-machine-status={phase ?? "offline"}
          onClick={props.onOpen}
          className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-sm outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
    >
      <span
        aria-hidden
        className={cn(
          "size-[5.5px] shrink-0 rounded-full",
          connectionPhaseDotClassName(phase ?? "offline"),
        )}
      />
      <span className="overflow-hidden whitespace-nowrap" style={LABEL_STYLE}>
        <span className="ps-[5px]">{props.label}</span>
      </span>
    </SharedTooltipTrigger>
  );
}

/**
 * One dot per machine this app knows, coloured by its connection. Sits at the end of the footer's
 * icon row and takes the room the icons leave.
 */
export const SidebarMachineStatus = memo(function SidebarMachineStatus() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const identities = useEnvironmentIdentities();
  if (identities.length === 0) return null;
  const openConnections = () => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/settings/connections" });
  };
  // Roughly what the dots and names need side by side, from the names' lengths.
  const namesWidthRem =
    identities.reduce((sum, identity) => sum + identity.label.length * 0.4 + 0.66, 0) +
    (identities.length - 1) * 0.66 +
    0.5;
  return (
    <SidebarMenuItem className="@container flex min-w-0 flex-1 justify-end">
      <div
        role="group"
        aria-label={gt`Machines`}
        data-sidebar-machine-status=""
        className="flex min-w-0 items-center justify-end gap-x-[10.5px] pe-[6.5px] text-[0.65625rem] text-secondary-label"
        style={{ "--machine-names-width": `${namesWidthRem}rem` } as CSSProperties}
      >
        {identities.map((identity) => (
          <SidebarMachineDot
            key={identity.environmentId}
            environmentId={identity.environmentId}
            label={identity.label}
            onOpen={openConnections}
          />
        ))}
      </div>
    </SidebarMenuItem>
  );
});
