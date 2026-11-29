using System.Text.Json;
using BaseApi.Tests.Support;
using Messaging.Contracts;
using Messaging.Transport;
using NSubstitute;
using Processor.Analyst.Health;
using Xunit;

namespace BaseApi.Tests.Analyst;

/// <summary>
/// The Analyst is its workflow's entry step, so it must OPEN a lineage rather than forward the empty
/// id it was handed.
/// <para>
/// Forwarding it looked like success from every angle that was being watched: the branch went out,
/// the entry step reported Completed and the orchestrator advanced its successor. The only sign was
/// three steps downstream, where the exporter reported "it was dispatched as an entry step, with no
/// execution to export" and threw the finding away. It did that on both of the two occasions in
/// seven days that a finding existed at all.
/// </para>
/// </summary>
public sealed class AnalystOpensItsOwnLineageTests
{
    private static readonly Guid W = Guid.NewGuid();
    private static readonly Guid S = Guid.NewGuid();
    private static readonly Guid P = Guid.NewGuid();
    private static readonly Guid C = Guid.NewGuid();

    private static async Task<ProcessedData> SendFor(Guid incomingExecutionId)
    {
        var sender = Substitute.For<IQueueSender>();
        var sends = new List<ProcessedData>();
        await sender.SendAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Do<ProcessedData>(sends.Add),
                               Arg.Any<CancellationToken>(), Arg.Any<string?>());

        // Out of the live set (rule break #16): something to report, so the report is sent.
        var processor = AnalystProcessorTests.Processor(new ScriptedModel(AnalystProcessorTests.Finish()),
            health: new AnalystProcessorTests.FakeHealth(new HealthSnapshot(AnalystProcessorTests.Now, false, true, [], null)));

        processor.BeginDispatch(TestDispatch.State(sender, C, W, S, P));

        await processor.ExecuteAsync(
            [], JsonSerializer.Serialize(new { targetWorkflowId = AnalystProcessorTests.Target }),
            incomingExecutionId,
            CancellationToken.None);

        return Assert.Single(sends);
    }

    [Fact]
    public async Task AnEntryDispatchOpensANewLineage()
    {
        // Guid.Empty is what an entry step is handed. Passing it straight on produces a branch the
        // exporter cannot read.
        var sent = await SendFor(Guid.Empty);

        Assert.NotEqual(Guid.Empty, sent.ExecutionId);

        // The report names the lineage it travels in.
        using var report = JsonDocument.Parse(sent.Data);
        Assert.Equal(sent.ExecutionId, report.RootElement.GetProperty("executionId").GetGuid());
        Assert.Equal(C, report.RootElement.GetProperty("correlationId").GetGuid());
    }

    [Fact]
    public async Task ADispatchThatAlreadyHasALineageStaysInIt()
    {
        // The conditional matters both ways: an Analyst wired downstream of something else is
        // continuing that lineage and must not fork a new one.
        var existing = Guid.NewGuid();

        var sent = await SendFor(existing);

        Assert.Equal(existing, sent.ExecutionId);
    }
}
