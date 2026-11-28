using BaseApi.Tests.Support;
using BaseProcessor.Core.Processing;
using Microsoft.Extensions.Time.Testing;
using Processor.Analyst;
using Processor.Analyst.Model;
using Xunit;

namespace BaseApi.Tests.Analyst;

/// <summary>
/// What a dispatch spent, and the case that matters: the attempt that failed. A failure is not
/// retried in process — it reschedules and pays again — so an attempt whose cost went unrecorded is
/// a running cost nobody can see.
/// </summary>
public sealed class TokenMeterTests
{
    private static ModelReply Reply(int input, int output) =>
        new([ScriptedModel.Call("report_fitness", new { problems = Array.Empty<object>() })],
            Text: null, input, output);

    [Fact]
    public async Task EveryCallThroughTheDecoratorIsCounted()
    {
        var meter = new TokenMeter();
        var model = new MeteredAnalystModel(
            new ScriptedModel(Reply(10, 5), Reply(100, 50)), meter);

        await model.SendAsync("s", [], [], CancellationToken.None);
        await model.SendAsync("s", [], [], CancellationToken.None);

        var reading = meter.Snapshot();

        Assert.Equal(2, reading.Calls);
        Assert.Equal(110, reading.Input);
        Assert.Equal(55, reading.Output);
        Assert.Equal(165, reading.Total);
    }

    [Fact]
    public async Task ACallThatThrowsRecordsNothing()
    {
        // A request that never came back was never billed for output; counting it would invent spend.
        var meter = new TokenMeter();
        var model = new MeteredAnalystModel(new ScriptedModel(), meter);

        await Assert.ThrowsAsync<InvalidOperationException>(
            () => model.SendAsync("s", [], [], CancellationToken.None));

        Assert.Equal(0, meter.Snapshot().Calls);
    }

    [Fact]
    public void ASnapshotDifferenceIsWhatOneDispatchSpent()
    {
        var meter = new TokenMeter();
        meter.Record(10, 5);

        var before = meter.Snapshot();
        meter.Record(200, 100);
        var spent = meter.Snapshot() - before;

        Assert.Equal(1, spent.Calls);
        Assert.Equal(300, spent.Total);
        Assert.Contains("300 tokens", spent.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task AFailedDispatchStillReportsWhatItSpent()
    {
        var meter = new TokenMeter();
        var logger = new RecordingLogger<AnalystProcessor>();

        // One paid reply that calls no tool, then the backend is gone: the dispatch fails and must
        // still account for the call it paid for on the way there.
        var model = new MeteredAnalystModel(
            new ScriptedModel(new ModelReply([], Text: "thinking", InputTokens: 40, OutputTokens: 20)), meter);

        var processor = new AnalystProcessor(
            model,
            AnalystProcessorTests.Panels(),
            new AnalystProcessorTests.FakeLineage(),
            new AnalystProcessorTests.FakeHealth(),
            new AnalystProcessorTests.FixedGraph(global::Processor.Analyst.Graph.GraphBriefing.Missing("no graph")),
            new AnalystProcessorTests.FakeMemory([]),
            logger,
            new FakeTimeProvider(AnalystProcessorTests.Now),
            meter: meter);

        await Assert.ThrowsAsync<FailedException>(
            () => processor.AnalyseAsync(
                new global::Processor.Analyst.Memory.RunIds(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid()),
                CancellationToken.None));

        var spend = logger.Records.Single(r => r.Message.Contains("spent", StringComparison.Ordinal));

        Assert.Contains("1 call(s)", spend.Message, StringComparison.Ordinal);
        Assert.Contains("60 tokens", spend.Message, StringComparison.Ordinal);
    }
}
