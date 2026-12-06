[English](README.md) | [简体中文](README.zh-CN.md)

# Dimensional Trading Post (界门交易行)

A browser-based dimensional shop management game built with **vanilla JavaScript + CSS** (zero framework dependencies). Open your portal to a chosen parallel world each day, trade with visiting merchants, process raw materials through multi-day machines, dispatch scavenging expeditions, and balance rent, theft, and transit risk.

## Gameplay & Content

- **2 Playable Worlds (9 more previewed in-development)**:
  - **Nuclear Wasteland**: Smelter, Assembler, and Chemical Bench production chains.
  - **Spirit Sect Realm**: Alchemy Furnace, Talisman Desk, and Spirit Field herbal cultivation.
- **Test-Locked Economy Rules**: Finished products are always `>= 1.5x` raw material value (empirically `1.8x–3.1x`), failed batches yield lower-value byproducts, and unpowered machines pause cleanly without consuming inputs.
- **Scale**: 228 items across 11 categories, 20 recipes, 6 machines, 9 merchants, and 258 art assets (with automatic emoji fallback if art is omitted).

## Development

```sh
npm install
npm run dev
npm test
npm run build
```

Art pipeline: `npm run art:manifest`, `npm run art:generate`, `npm run art:index`. Save key: `xxsxWastelandShopV1`.

## Governance & Compliance

- [NOTICE.md](./NOTICE.md) — Original authorship, public references & non-affiliation notice
- [CONTRIBUTING.md](./CONTRIBUTING.md) — Contribution & bilingual documentation guidelines
- [SECURITY.md](./SECURITY.md) — Security policy & issue reporting
- [CHANGELOG.md](./CHANGELOG.md) — Version history
- [LICENSE](./LICENSE) — GNU AGPLv3
