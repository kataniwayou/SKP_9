namespace Processor.Analyst.Model;

/// <summary>
/// Where the model lives. Bound from <c>Analyst:Model:*</c>, which the manifest fills from plain
/// environment variables, including <see cref="ApiKey"/> — a deliberate decision, not an oversight:
/// this key is not held in a Kubernetes Secret, so rotating it is a commit rather than a
/// <c>kubectl</c> command.
/// <para>
/// <b>Credentials are a property of where the processor runs, never of the workflow.</b> They must
/// not appear in the assignment payload — the payload says what to analyse, the deployment says what
/// it may talk to.
/// </para>
/// <para>
/// <b>The model id and effort live here, as environment variables.</b> Env vars freeze at container
/// start, so every run of a pod talks to one model at one effort; neither should arrive from a
/// reloadable source.
/// </para>
/// </summary>
internal sealed class AnalystModelOptions
{
    /// <summary>
    /// The model to call, e.g. <c>kimi-k3</c>.
    /// <para>
    /// <b>This must arrive as an environment variable, never a reloadable config file</b>, so a pod
    /// never changes model mid-life.
    /// </para>
    /// </summary>
    public string? ModelId { get; set; }

    /// <summary>
    /// <c>low</c>, <c>high</c> or <c>max</c>. Set it explicitly — the endpoint defaults to <c>max</c>,
    /// which is the most expensive setting, and reasoning tokens bill as output. Thinking cannot be
    /// disabled on this model. Same env-var-only rule as <see cref="ModelId"/>.
    /// </summary>
    public string? ReasoningEffort { get; set; }

    /// <summary>
    /// The Moonshot API key. Deliberately unguarded: a missing or empty key must NOT crash at boot --
    /// it produces a request the endpoint rejects, which becomes an <c>AnalysisImpossibleException</c>
    /// and so a per-dispatch <c>Failed</c> step, never a crash loop. Passing a null or empty key to
    /// <c>AuthenticationHeaderValue("Bearer", …)</c> is legal and is the intended path. Do not add a
    /// startup guard here to match <see cref="ModelId"/> or <see cref="ReasoningEffort"/> -- doing so
    /// would turn a per-dispatch failure into a boot-time crash loop.
    /// </summary>
    public string? ApiKey { get; set; }

    /// <summary>
    /// The endpoint's base address, e.g. <c>https://api.moonshot.ai/v1</c>. A trailing slash is added
    /// if absent — without one, <see cref="Uri"/> composition drops the last path segment and requests
    /// go to <c>/chat/completions</c> instead of <c>/v1/chat/completions</c>.
    /// </summary>
    public string? BaseUrl { get; set; }
}
