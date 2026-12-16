import coinAsset from "../assets/inventory/coin.png";
import butterflyAsset from "../assets/inventory/butterfly-specimen.png";

const itemImages = new Map([
  ["coin", coinAsset],
  ["butterfly-specimen", butterflyAsset],
]);

export const itemIconImages = [...itemImages.values()];

export default function ItemIcon({ icon, className = "inventory__item-icon" }) {
  const artwork = itemImages.get(icon);
  return artwork ? <img className={className} src={artwork} alt="" aria-hidden="true" draggable={false} /> : null;
}
