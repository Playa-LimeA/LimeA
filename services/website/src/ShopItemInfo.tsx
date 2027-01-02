type Item = { name: string; priceLabel: string; intro: string };

export function ShopItemInfo({ item }: { item: Item }) {
  return (
    <div className="shop-info">
      <div>
        <div className="shop-item-name">
          <h2>{item.name}</h2>
          <strong className="shop-price">{item.priceLabel}</strong>
        </div>
        <p>{item.intro}</p>
      </div>
      <span className="shop-arrow" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <path d="M4 12h15m-6-6 6 6-6 6" />
        </svg>
      </span>
    </div>
  );
}
