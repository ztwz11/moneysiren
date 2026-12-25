import {
  AudioLines,
  Box,
  Boxes,
  Clapperboard,
  Cloud,
  CodeXml,
  Image as ImageIcon,
  MessageSquareText,
  Music,
  type LucideIcon,
} from "lucide-react";
import { findAvailableProvider, type ServiceKind } from "../lib/provider-catalog";
import { providerIconAssetFor } from "../lib/provider-icon-assets";

// Neutral symbols for services whose brand logo is not bundled.
const serviceKindIcons: Record<ServiceKind, LucideIcon> = {
  music: Music,
  image: ImageIcon,
  model_3d: Box,
  voice: AudioLines,
  video: Clapperboard,
  model_api: Boxes,
  llm_api: MessageSquareText,
  coding_tool: CodeXml,
};

export function ProviderIcon({
  providerKey,
  className,
}: {
  providerKey: string;
  className: string;
}) {
  const asset = providerIconAssetFor(providerKey);
  const serviceKind = asset === undefined ? findAvailableProvider(providerKey)?.serviceKind : undefined;
  const FallbackIcon = serviceKind === undefined ? Cloud : serviceKindIcons[serviceKind];
  const iconClassName = asset !== undefined
    ? `${className} provider-mark-${asset.brandKey}`
    : serviceKind !== undefined
      ? `${className} provider-mark-symbol`
      : className;

  return (
    <span aria-hidden="true" className={iconClassName}>
      {asset === undefined ? (
        <FallbackIcon aria-hidden="true" className="provider-icon-fallback" strokeWidth={1.8} />
      ) : (
        <img alt="" draggable={false} src={`/provider-icons/${asset.filename}`} />
      )}
    </span>
  );
}
