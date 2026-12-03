// Example test-data module for scenarios: default export (count) => data.
export default function rows(count = 10) {
  return Array.from({ length: count }, (_, i) => ({ id: String(i + 1), tag: `RU-${String(i + 1).padStart(4, "0")}`, kg: 90 + (i % 50) / 2 }));
}
