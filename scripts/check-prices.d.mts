import type { PriceTable } from '../src/prices.ts';

type Rates = Pick<PriceTable['models'][string], 'input' | 'output' | 'write5m' | 'write1h' | 'read'>;
export function parsePrices(page: string): Record<string, Rates>;
export function comparePrices(table: PriceTable, parsed: Record<string, Rates>, date: string): { changed: boolean; table: PriceTable; summary: string };
export function checkPrices(): Promise<number>;
