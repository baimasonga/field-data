<!-- Copyright 2026 Field Data Developers. Licensed under the Apache License, Version 2.0. -->
<template>
  <section aria-label="Imagery uncertainty map">
    <h4>Imagery uncertainty map</h4>
    <figure>
      <canvas ref="canvas" :width="size" :height="size" aria-hidden="true"></canvas>
      <figcaption>Each square is a 10 m cell on the {{ result.grid.crs }} analysis grid. Outlines show the pixels in the selected cluster.</figcaption>
    </figure>
    <label v-if="result.candidates.length">Highlight change candidate
      <select v-model.number="selected" class="form-control">
        <option :value="0">All candidates</option>
        <option v-for="candidate in result.candidates" :key="candidate.id" :value="candidate.id">Candidate {{ candidate.id }} · {{ candidate.kind }} · {{ candidate.pixels }} pixels</option>
      </select>
    </label>
    <table class="table">
      <caption>Comparison coverage by pixel</caption>
      <thead><tr><th scope="col">Evidence available</th><th scope="col">Pixels</th></tr></thead>
      <tbody>
<tr v-for="(color, index) in colors" :key="color">
        <td><span class="swatch" :style="{ backgroundColor: color }" aria-hidden="true"></span> {{ labels[index] }}</td>
        <td>{{ counts[index] }}</td>
      </tr>
</tbody>
    </table>
    <p>Reported position accuracy: {{ location?.accuracy ?? 'unknown' }}<template v-if="location?.accuracy != null"> m</template>. The masked cells include cloud, shadow, snow, missing data and other masked classes. Wider survey representativeness and change probabilities are unknown.</p>
  </section>
</template>
<script setup>
import { computed, onMounted, ref, watch } from 'vue';

const props = defineProps({ result: { type: Object, required: true }, location: { type: Object, default: null } });
const colors = ['#343e4b', '#8372a3', '#e8b565', '#b9ddd5'];
const labels = ['Neither scene usable', 'Earlier scene only', 'Later scene only', 'Both scenes usable'];
const pixelSize = 8;
const size = 32 * pixelSize;
const canvas = ref(null);
const selected = ref(0);
const cells = computed(() => props.result.before.pixels.red.map((value, index) =>
  Number(value != null && props.result.before.pixels.nir[index] != null) +
  2 * Number(props.result.after.pixels.red[index] != null && props.result.after.pixels.nir[index] != null)));
const counts = computed(() => colors.map((_, index) => cells.value.filter(status => status === index).length));
const paint = () => {
  const ctx = canvas.value?.getContext('2d');
  if (!ctx) return;
  const highlights = new Set(props.result.candidates
    .filter(candidate => !selected.value || candidate.id === selected.value).flatMap(candidate => candidate.cells));
  cells.value.forEach((status, index) => {
    const x = (index % 32) * pixelSize;
    const y = Math.floor(index / 32) * pixelSize;
    ctx.fillStyle = colors[status];
    ctx.fillRect(x, y, pixelSize, pixelSize);
    if (highlights.has(index)) {
      ctx.strokeStyle = '#111827';
      ctx.strokeRect(x + 0.5, y + 0.5, pixelSize - 1, pixelSize - 1);
    }
  });
};
onMounted(paint);
watch([cells, selected], paint);
</script>
<style scoped>
section { margin-block: 16px; }
canvas { max-width: 100%; image-rendering: pixelated; }
.swatch { display: inline-block; width: 1em; height: 1em; vertical-align: middle; }
</style>
