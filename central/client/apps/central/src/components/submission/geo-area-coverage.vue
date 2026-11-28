<!-- Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0. -->
<template>
  <section aria-label="Satellite coverage by area">
    <h2>Satellite coverage by area</h2>
    <button type="button" class="btn btn-default" :disabled="busy" @click="load">{{ data ? 'Refresh satellite coverage' : 'Load satellite coverage' }}</button>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="data">
      <p>{{ data.withComparison }} of {{ data.totalSubmissions }} current submissions have a finished satellite comparison. Each square is 0.05° wide and contains at least three compared submissions. {{ data.suppressedCells }} sparse cells are hidden.</p>
      <p>The map shows usable comparisons as a share of finished comparisons. The table breaks down source age, accuracy, imagery usability and candidate-review coverage. These observations do not establish survey representativeness or calibrated probability of change.</p>
      <p v-if="data.truncated">Showing the first 500 eligible cells in coordinate order.</p>
      <div v-show="data.cells.length" ref="mapEl" class="coverage-map" aria-label="Aggregated satellite comparison map"></div>
      <p v-if="!data.cells.length" role="status">There are no eligible cells to show.</p>
      <div v-else class="coverage-table" role="region" aria-label="Satellite coverage table" tabindex="0">
        <table class="table">
          <thead><tr><th scope="col">Cell south, west</th><th scope="col">Comparisons</th><th scope="col">Usable</th><th scope="col">Withheld / failed</th><th scope="col">Mean paired coverage</th><th scope="col">Mean reported accuracy</th><th scope="col">Over 90 days old</th><th scope="col">Candidate reviewed</th></tr></thead>
          <tbody>
<tr v-for="cell in data.cells" :key="`${cell.latitude}:${cell.longitude}`">
            <td><button type="button" class="btn btn-link" :disabled="!displayable(cell)" @click="select(cell)">{{ south(cell).toFixed(2) }}, {{ west(cell).toFixed(2) }}</button></td>
            <td>{{ cell.observations }}</td><td>{{ cell.usable }}</td><td>{{ cell.withheld }} / {{ cell.failed }}</td>
            <td>{{ cell.meanPairedCoverage == null ? 'Unknown' : `${Math.round(cell.meanPairedCoverage * 100)}%` }}</td>
            <td>{{ cell.meanReportedAccuracyM == null ? 'Unknown' : `${cell.meanReportedAccuracyM} m` }} ({{ cell.unknownAccuracy }} unknown)</td>
            <td>{{ cell.olderObservations }}</td><td>{{ cell.reviewedObservations }}</td>
          </tr>
</tbody>
        </table>
      </div>
    </template>
  </section>
</template>
<script setup>
import { nextTick, onBeforeUnmount, ref } from 'vue';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import useRequest from '../../composables/request';
import { apiPaths } from '../../util/request';

const props = defineProps({ projectId: { type: String, required: true }, xmlFormId: { type: String, required: true } });
const { request } = useRequest();
const data = ref(null);
const error = ref('');
const busy = ref(false);
const mapEl = ref(null);
let map;
let disposed = false;
const south = cell => cell.latitude / 20 - 90;
const west = cell => cell.longitude / 20 - 180;
const displayable = cell => south(cell) >= -85 && south(cell) + 0.05 <= 85;
const bounds = cell => [[south(cell), west(cell)], [south(cell) + 0.05, west(cell) + 0.05]];
const select = cell => map?.fitBounds(bounds(cell), { maxZoom: 12 });
const load = async () => {
  busy.value = true;
  error.value = '';
  try {
    const result = (await request({ method: 'GET', url: `${apiPaths.form(props.projectId, props.xmlFormId)}/geo-coverage`, alert: false })).data;
    if (disposed) return;
    data.value = result;
    await nextTick();
    if (disposed) return;
    map?.remove();
    map = null;
    if (!result.cells.length) return;
    map = L.map(mapEl.value, { scrollWheelZoom: false, dragging: false }).setView([0, 0], 2);
    const layers = L.featureGroup(result.cells.filter(displayable).map(cell =>
      L.rectangle(bounds(cell), { color: '#304a60', weight: 1, fillColor: '#087f73', fillOpacity: 0.15 + 0.75 * (cell.usable / cell.observations) })
        .bindTooltip(`${cell.usable} of ${cell.observations} comparisons usable`))).addTo(map);
    if (layers.getBounds().isValid()) map.fitBounds(layers.getBounds().pad(0.1), { maxZoom: 12 });
  } catch { error.value = 'Satellite coverage could not be loaded.'; } finally { busy.value = false; }
};
onBeforeUnmount(() => { disposed = true; map?.remove(); });
</script>
<style scoped>
section { margin-block: 20px; }
.coverage-map { height: 320px; background: #eef3f6; border: 1px solid #a9bbc6; }
.coverage-table { overflow-x: auto; }
</style>
