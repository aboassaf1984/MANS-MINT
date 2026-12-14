// API exchanges SAR as decimal numbers; storage uses integer halalas.
export const toHalalas = (sar) => (sar === null || sar === undefined ? null : Math.round(Number(sar) * 100));
export const toSar = (h) => (h === null || h === undefined ? null : Math.round(h) / 100);
