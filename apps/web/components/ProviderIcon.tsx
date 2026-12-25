import { AudioLines, Box, Boxes, Clapperboard, Cloud, Image as ImageIcon, Music, type LucideIcon } from "lucide-react";
import { findAvailableProvider, type CreativeKind } from "../lib/provider-catalog";
import { providerIconAssetFor } from "../lib/provider-icon-assets";

// Neutral symbols for services whose brand logo is not bundled.
const creativeKindIcons: Record<CreativeKind, LucideIcon> = {
  music: Music,
  image: ImageIcon,
  model_3d: Box,
  voice: AudioLines,
  video: Clapperboard,
  model_api: Boxes,
};

export function ProviderIcon({
  providerKey,
  className,
}: {
  providerKey: string;
  className: string;
}) {
  const asset = providerIconAssetFor(providerKey);
  const creativeKind = asset === undefined ? findAvailableProvider(providerKey)?.creativeKind : undefined;
  const FallbackIcon = creativeKind === undefined ? Cloud : creativeKindIcons[creativeKind];
  const iconClassName = asset !== undefined
    ? `${className} provider-mark-${asset.brandKey}`
    : creativeKind !== undefined
      ? `${className} provider-mark-creative`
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
