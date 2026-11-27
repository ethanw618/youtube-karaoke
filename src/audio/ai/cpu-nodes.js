// Normalization nodes that overflow fp16 on WebGPU and must run on the CPU, or the model returns NaN.
// Source: https://huggingface.co/monteslu/htdemucs-web-onnx (README, "Piece 0 requires ... pinned to CPU").
export const CPU_NODES = [
  '/ReduceMean', '/Sub', '/Pow', '/ReduceMean_1', '/Clip', '/Sqrt', '/Add', '/Div',
  '/ReduceMean_2', '/Sub_1', '/Pow_1', '/ReduceMean_3', '/Clip_1', '/Sqrt_1', '/Add_1', '/Div_1',
];
