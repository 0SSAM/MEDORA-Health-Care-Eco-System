/**
 * Public, deployment-stable MEDORA branding assets.
 * All paths are same-origin files shipped in client/public — never external
 * storage URLs, which break on self-hosted/Render deployments. Raster icons
 * are generated from the canonical SVG by scripts/generate-brand-assets.mjs;
 * in-app surfaces should prefer the <MedoraLogo> component.
 */
export const MEDORA_LOGO_PRIMARY = "/logo/medora-logo.svg";
export const MEDORA_LOGO_MARK = "/icons/medora-512.png";
export const MEDORA_OG_IMAGE = "/logo/og-image.png";
