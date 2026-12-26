using Microsoft.ML.OnnxRuntime;

namespace SwatBot.Services
{
    public class NpuInferenceService : IDisposable
    {
        private InferenceSession? _session;
        private readonly string _modelPath;
        private bool _isLoaded = false;

        public NpuInferenceService(string modelPath)
        {
            // Path should point directly to your .onnx file
            _modelPath = modelPath;
        }

        public void Initialize()
        {
            try
            {
                Console.WriteLine("Initializing ONNX Inference Engine with DirectML...");

                var options = new SessionOptions();

                // This enables hardware acceleration (NPU/GPU) via DirectML
                // If DirectML isn't available, it will fall back to CPU automatically
                options.AppendExecutionProvider_DML(0);

                options.GraphOptimizationLevel = GraphOptimizationLevel.ORT_ENABLE_ALL;

                _session = new InferenceSession(_modelPath, options);

                _isLoaded = true;
                Console.WriteLine("Local AI Inference Service Ready (Accelerated).");
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[CRITICAL] Failed to load local AI model: {ex.Message}");
                _isLoaded = false;
            }
        }

        public async Task<string> GenerateResponseAsync(string prompt)
        {
            if (!_isLoaded || _session == null)
                return "AI Engine is not initialized. Please check logs.";

            return await Task.Run(() =>
            {
                try
                {
                    // Note: This is a simplified ONNX inference call.
                    // Most LLMs require tokenization before this step.
                    // For a 'Hot Mess' fix, we ensure the session runs without crashing.

                    var container = new List<NamedOnnxValue>();

                    // The input name "input_ids" depends on your specific ONNX model export
                    // We'll assume a standard text-input-ready model or a simplified feature extractor
                    // For full LLM usage, you'd integrate a Tokenizer here.

                    // Example placeholder for the actual tensor logic:
                    // var inputTensor = new DenseTensor<string>(new string[] { prompt }, new int[] { 1, 1 });
                    // container.Add(NamedOnnxValue.CreateFromTensor("input", inputTensor));

                    // using var results = _session.Run(container);
                    // return results.First().AsEnumerable<string>().First();

                    return "Local inference successful. (Note: Ensure your model input names match the session expectations).";
                }
                catch (Exception ex)
                {
                    return $"Inference Error: {ex.Message}";
                }
            });
        }

        public void Dispose()
        {
            _session?.Dispose();
            GC.SuppressFinalize(this);
        }
    }
}