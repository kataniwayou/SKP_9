using System.Text;
using BaseProcessor.Core.Startup;
using BaseProcessor.Core.Validation;
using Processor.Analyst;
using Xunit;

namespace BaseApi.Tests.Analyst;

/// <summary>The v3 payload (spec §9): <c>{ "targetWorkflowId" }</c> and nothing else.</summary>
public sealed class AnalystConfigSchemaTests
{
    private static string Definition()
        => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Schemas", "analyst-config.json"));

    private const string Valid = """{"targetWorkflowId":"11111111-1111-1111-1111-111111111111"}""";

    private static bool Validates(string payload, out IReadOnlyList<string> errors)
    {
        var ok = ProcessorJsonSchemaValidator.TryValidate(Definition(), Encoding.UTF8.GetBytes(payload), out var e);
        errors = e;
        return ok;
    }

    [Fact]
    public void TheSchemaDescribesTheConfigRecord()
    {
        // The check ProcessorStartupOrchestrator runs at startup, run here so a mismatch fails the build.
        var problems = ConfigSchemaConformance.Check(typeof(AnalystConfig), Definition());

        Assert.Empty(problems);
    }

    [Fact]
    public void OnlyTargetWorkflowIdValidates()
    {
        Assert.True(Validates(Valid, out var errors), string.Join("; ", errors));
        Assert.False(Validates("{}", out _));
        Assert.False(Validates("""{"TargetWorkflowId":"11111111-1111-1111-1111-111111111111"}""", out _));
        Assert.False(Validates("""{"targetWorkflowId":"11111111-1111-1111-1111-111111111111","modelId":"x"}""", out _));
    }

    [Fact]
    public void TheOldPromptFieldIsRejected()
    {
        // The v2 fields are gone: additionalProperties:false refuses a payload still carrying them.
        Assert.False(Validates(
            """{"targetWorkflowId":"11111111-1111-1111-1111-111111111111","prompt":"Look for drift."}""", out _));
        Assert.False(Validates(
            """{"targetWorkflowId":"11111111-1111-1111-1111-111111111111","windowMinutes":360}""", out _));
    }

    [Fact]
    public void AMalformedTargetWorkflowIdIsRejected()
    {
        // format:uuid is an annotation only here (no RequireFormatValidation); pattern enforces the shape.
        Assert.False(Validates("""{"targetWorkflowId":"not-a-uuid-at-all"}""", out var errors));
        Assert.Contains(errors, e => e.Contains("pattern"));
    }
}
