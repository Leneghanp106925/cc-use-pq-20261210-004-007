const sites = [
  { id: 'ridge', name: '青石岭', zone: '西线', planted: 48, x: 32, y: 42, soil: '碎石坡', species: '侧柏' },
  { id: 'terrace', name: '背阴台', zone: '西线', planted: 60, x: 132, y: 67, soil: '台地', species: '油松' },
  { id: 'saddle', name: '岭鞍口', zone: '中线', planted: 40, x: 221, y: 25, soil: '裸土坡', species: '侧柏' },
  { id: 'hollow', name: '榆树洼', zone: '东线', planted: 72, x: 287, y: 102, soil: '沟谷', species: '榆树' },
  { id: 'bank', name: '东堤坡', zone: '东线', planted: 54, x: 365, y: 47, soil: '砾质台地', species: '油松' },
  { id: 'grove', name: '低坳林', zone: '中线', planted: 64, x: 198, y: 158, soil: '缓坡', species: '侧柏' },
];
const depots = [
  { id: 'west', name: '西侧蓄水点', capacity: 420, shift: 210, x: 37, y: 146 },
  { id: 'east', name: '岭东蓄水点', capacity: 360, shift: 160, x: 359, y: 149 },
];
const links = [
  ['west', 'ridge', 11, 34], ['west', 'terrace', 14, 20],
  ['ridge', 'terrace', 8, 22], ['terrace', 'saddle', 12, 56],
  ['terrace', 'grove', 13, 28], ['saddle', 'bank', 12, 36],
  ['saddle', 'hollow', 16, 45], ['grove', 'hollow', 9, 22],
  ['hollow', 'bank', 7, 16], ['east', 'hollow', 10, 14],
  ['east', 'bank', 15, 40], ['east', 'grove', 18, 30],
];

export const plots = Object.freeze(sites.map(Object.freeze));
export const stations = Object.freeze(depots.map(Object.freeze));
export const segments = Object.freeze(links.map(Object.freeze));

const byPlot = new Map(plots.map(plot => [plot.id, plot]));
const byStation = new Map(stations.map(station => [station.id, station]));

export function plot(id) {
  return byPlot.get(id);
}

export function station(id) {
  return byStation.get(id);
}

export function layout() {
  return { plots, stations, segments };
}
