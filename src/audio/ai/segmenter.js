// Streaming overlap-add around a fixed-length separation model.
//
// Each call takes `stride` new samples. The model sees a full segment: the last `overlap` input
// samples plus the new stride. Output samples are final once no later segment overlaps them,
// so each call returns `stride` samples delayed by `overlap`:
//   - the original mix (from history), and
//   - the separated vocals, crossfaded linearly over the overlap with the previous segment.

export class OverlapSegmenter {
  /**
   * @param {{ segmentSize: number, overlap: number,
   *   separate: (l: Float32Array, r: Float32Array) => Promise<{ left: Float32Array, right: Float32Array }> }} opts
   */
  constructor({ segmentSize, overlap, separate }) {
    if (overlap <= 0 || overlap * 2 > segmentSize) throw new Error('bad overlap');
    this.segmentSize = segmentSize;
    this.overlap = overlap;
    this.separate = separate;
    this.histL = new Float32Array(overlap);
    this.histR = new Float32Array(overlap);
    this.tailL = new Float32Array(overlap);
    this.tailR = new Float32Array(overlap);
  }

  get stride() {
    return this.segmentSize - this.overlap;
  }

  /** Output lags input by this many samples. */
  get outputDelaySamples() {
    return this.overlap;
  }

  /** @returns {Promise<{ mixL, mixR, vocL, vocR }>} each `stride` samples */
  async processStride(l, r) {
    const { overlap: ov, stride, segmentSize } = this;
    if (l.length !== stride || r.length !== stride) throw new Error(`expected ${stride} samples`);
    const segL = new Float32Array(segmentSize);
    const segR = new Float32Array(segmentSize);
    segL.set(this.histL); segL.set(l, ov);
    segR.set(this.histR); segR.set(r, ov);

    const voc = await this.separate(segL, segR);

    const vocL = new Float32Array(stride);
    const vocR = new Float32Array(stride);
    for (let i = 0; i < stride; i++) {
      if (i < ov) {
        const w = i / ov;
        vocL[i] = this.tailL[i] * (1 - w) + voc.left[i] * w;
        vocR[i] = this.tailR[i] * (1 - w) + voc.right[i] * w;
      } else {
        vocL[i] = voc.left[i];
        vocR[i] = voc.right[i];
      }
    }
    this.tailL = voc.left.slice(stride, segmentSize);
    this.tailR = voc.right.slice(stride, segmentSize);
    this.histL = l.slice(stride - ov);
    this.histR = r.slice(stride - ov);
    return { mixL: segL.subarray(0, stride), mixR: segR.subarray(0, stride), vocL, vocR };
  }
}
