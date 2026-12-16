/* Local image inspection for Discovery: palette, layout, visual similarity, near-duplicates, and optional OCR. */

const SAMPLE = 24;

function clamp01(value) {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

function hammingHex(a, b) {
  if (!a || !b || a.length !== b.length) return 999;
  let distance = 0;
  for (let index = 0; index < a.length; index += 1) {
    let diff = parseInt(a[index], 16) ^ parseInt(b[index], 16);
    while (diff) {
      distance += diff & 1;
      diff >>= 1;
    }
  }
  return distance;
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    if (!src) {
      reject(new Error('No image'));
      return;
    }
    const image = new Image();
    image.decoding = 'async';
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Image could not load'));
    image.src = src;
  });
}

export function extractFeatures(image) {
  if (!image || !image.naturalWidth || !image.naturalHeight) return null;
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE;
  canvas.height = SAMPLE;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(image, 0, 0, SAMPLE, SAMPLE);
  let pixels;
  try {
    pixels = context.getImageData(0, 0, SAMPLE, SAMPLE).data;
  } catch {
    return null;
  }

  const luminance = new Float32Array(SAMPLE * SAMPLE);
  const saturationGrid = new Float32Array(SAMPLE * SAMPLE);
  const hueHist = new Array(12).fill(0);
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let lumSum = 0;
  let satSum = 0;
  let lowSat = 0;
  let colored = 0;

  for (let index = 0; index < SAMPLE * SAMPLE; index += 1) {
    const r = pixels[index * 4] / 255;
    const g = pixels[index * 4 + 1] / 255;
    const b = pixels[index * 4 + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    const sat = max <= 0.001 ? 0 : chroma / max;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luminance[index] = lum;
    saturationGrid[index] = sat;
    rSum += r;
    gSum += g;
    bSum += b;
    lumSum += lum;
    satSum += sat;
    if (sat < 0.12) lowSat += 1;
    if (sat > 0.1 && chroma > 0.02) {
      colored += 1;
      let hue = 0;
      if (max === r) hue = ((g - b) / chroma) % 6;
      else if (max === g) hue = (b - r) / chroma + 2;
      else hue = (r - g) / chroma + 4;
      hue = (hue * 60 + 360) % 360;
      const bin = Math.min(11, Math.floor(hue / 30));
      hueHist[bin] += sat * (0.25 + max * 0.75);
    }
  }

  const pixelCount = SAMPLE * SAMPLE;
  const avgR = rSum / pixelCount;
  const avgG = gSum / pixelCount;
  const avgB = bSum / pixelCount;
  const brightness = lumSum / pixelCount;
  const saturation = satSum / pixelCount;
  let variance = 0;
  for (let index = 0; index < pixelCount; index += 1) {
    const delta = luminance[index] - brightness;
    variance += delta * delta;
  }
  const contrast = clamp01(Math.sqrt(variance / pixelCount) * 2.2);
  const hueTotal = hueHist.reduce((sum, value) => sum + value, 0) || 1;
  const normalizedHue = hueHist.map((value) => Math.round((value / hueTotal) * 1000) / 1000);
  const monochrome = saturation < 0.17 || lowSat / pixelCount > 0.82;

  const grid = new Array(16).fill(0);
  for (let y = 0; y < SAMPLE; y += 1) {
    for (let x = 0; x < SAMPLE; x += 1) {
      const cell = Math.min(3, Math.floor((y / SAMPLE) * 4)) * 4 + Math.min(3, Math.floor((x / SAMPLE) * 4));
      grid[cell] += luminance[y * SAMPLE + x];
    }
  }
  const cellSize = (SAMPLE / 4) * (SAMPLE / 4);
  const normalizedGrid = grid.map((value) => Math.round((value / cellSize) * 1000) / 1000);

  /* Difference hash (9 x 8) and average hash (8 x 8) from the same grid. */
  const grayAt = (gx, gy, size) => {
    let sum = 0;
    let count = 0;
    const x0 = Math.floor((gx / size) * SAMPLE);
    const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) / size) * SAMPLE));
    const y0 = Math.floor((gy / size) * SAMPLE);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) / size) * SAMPLE));
    for (let y = y0; y < Math.min(SAMPLE, y1); y += 1) {
      for (let x = x0; x < Math.min(SAMPLE, x1); x += 1) {
        sum += luminance[y * SAMPLE + x];
        count += 1;
      }
    }
    return count ? sum / count : 0;
  };
  let hash = '';
  for (let y = 0; y < 8; y += 1) {
    let nibble = 0;
    let bits = 0;
    let hex = '';
    for (let x = 0; x < 8; x += 1) {
      const bit = grayAt(x, y, 8) > grayAt(x + 1, y, 8) ? 1 : 0;
      nibble = (nibble << 1) | bit;
      bits += 1;
      if (bits === 4) {
        hex += nibble.toString(16);
        nibble = 0;
        bits = 0;
      }
    }
    hash += hex;
  }
  const averages = [];
  for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) averages.push(grayAt(x, y, 8));
  const meanGray = averages.reduce((sum, value) => sum + value, 0) / averages.length;
  let ahash = '';
  for (let index = 0; index < 64; index += 4) {
    let nibble = 0;
    for (let bit = 0; bit < 4; bit += 1) nibble = (nibble << 1) | (averages[index + bit] > meanGray ? 1 : 0);
    ahash += nibble.toString(16);
  }

  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const aspect = width / height;
  const orientation = aspect > 1.08 ? 'landscape' : aspect < 0.92 ? 'portrait' : 'square';
  return {
    width,
    height,
    aspect: Math.round(aspect * 1000) / 1000,
    orientation,
    avg: [Math.round(avgR * 255), Math.round(avgG * 255), Math.round(avgB * 255)],
    brightness: Math.round(brightness * 1000) / 1000,
    saturation: Math.round(saturation * 1000) / 1000,
    contrast: Math.round(contrast * 1000) / 1000,
    monochrome,
    coloredRatio: Math.round((colored / pixelCount) * 1000) / 1000,
    hueHist: normalizedHue,
    grid: normalizedGrid,
    hash,
    ahash,
  };
}

export async function analyzeSource(src) {
  try {
    const image = await loadImage(src);
    const features = extractFeatures(image);
    let ocrText = '';
    let ocrAvailable = false;
    const Detector = window.TextDetector;
    if (typeof Detector === 'function') {
      ocrAvailable = true;
      try {
        const detector = new Detector();
        const results = await Promise.race([
          detector.detect(image),
          new Promise((resolve) => setTimeout(() => resolve([]), 2600)),
        ]);
        ocrText = (Array.isArray(results) ? results : [])
          .map((item) => item?.rawText || '')
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .slice(0, 500);
      } catch {
        ocrText = '';
      }
    }
    return { features, ocrText, ocrAvailable };
  } catch {
    return { features: null, ocrText: '', ocrAvailable: false };
  }
}

export function visualSimilarity(a, b) {
  if (!a || !b) return null;
  const aMono = a.monochrome === true;
  const bMono = b.monochrome === true;
  let hueDot = 0;
  let aLen = 0;
  let bLen = 0;
  for (let index = 0; index < 12; index += 1) {
    const av = a.hueHist?.[index] || 0;
    const bv = b.hueHist?.[index] || 0;
    hueDot += av * bv;
    aLen += av * av;
    bLen += bv * bv;
  }
  const hueCos = aLen && bLen ? hueDot / Math.sqrt(aLen * bLen) : 0;
  const hueSim = aMono && bMono ? 1 : aMono !== bMono ? 0.18 : hueCos;
  const aRgb = (a.avg || [128, 128, 128]).map((value) => value / 255);
  const bRgb = (b.avg || [128, 128, 128]).map((value) => value / 255);
  const rgbDist = Math.sqrt(
    ((aRgb[0] - bRgb[0]) ** 2 + (aRgb[1] - bRgb[1]) ** 2 + (aRgb[2] - bRgb[2]) ** 2) / 3
  );
  const rgbSim = clamp01(1 - rgbDist * 1.25);
  const brightnessSim = clamp01(1 - Math.abs((a.brightness || 0) - (b.brightness || 0)) * 1.4);
  const saturationSim = clamp01(1 - Math.abs((a.saturation || 0) - (b.saturation || 0)) * 1.6);
  const colorScore = 0.4 * hueSim + 0.3 * rgbSim + 0.15 * brightnessSim + 0.15 * saturationSim;

  let gridDiff = 0;
  for (let index = 0; index < 16; index += 1) {
    gridDiff += Math.abs((a.grid?.[index] || 0) - (b.grid?.[index] || 0));
  }
  const layoutSim = clamp01(1 - (gridDiff / 16) * 2.4);
  const structureSim = clamp01(1 - hammingHex(a.hash, b.hash) / 64);
  const aspectSim = clamp01(1 - Math.abs(Math.log((a.aspect || 1) / (b.aspect || 1))) / 0.9);
  return Math.round(clamp01(0.45 * colorScore + 0.2 * layoutSim + 0.25 * structureSim + 0.1 * aspectSim) * 1000) / 1000;
}

export function isNearDuplicate(a, b) {
  if (!a || !b) return false;
  if (!a.hash || !b.hash) return false;
  const aspectGap = Math.abs(Math.log((a.aspect || 1) / (b.aspect || 1)));
  return hammingHex(a.hash, b.hash) <= 5 && aspectGap <= 0.1 && hammingHex(a.ahash, b.ahash) <= 6;
}

export function featureSummary(features) {
  if (!features) return null;
  return {
    width: features.width,
    height: features.height,
    aspect: features.aspect,
    orientation: features.orientation,
    saturation: features.saturation,
    brightness: features.brightness,
    contrast: features.contrast,
    monochrome: features.monochrome,
  };
}
