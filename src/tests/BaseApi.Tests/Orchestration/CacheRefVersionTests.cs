using System.Text.Json;
using Messaging.Contracts;
using Xunit;

namespace BaseApi.Tests.Orchestration;

/// <summary>
/// A cache ref carries the cache row's version, and a start message from before it still reads.
/// Kept apart from the Postgres-backed start tests so it always runs.
/// </summary>
public sealed class CacheRefVersionTests
{
    [Fact]
    public void AStartMessageWithoutVersionsStillDeserializes()
    {
        var id = Guid.NewGuid();
        var json = $$$"""
            {"Workflow":{"WorkflowId":"{{{Guid.NewGuid()}}}","EntryStepIds":[],"Steps":[],"Caches":[],
             "CacheRefs":[{"CacheId":"{{{id}}}","Root":"r"}]}}
            """;

        var start = JsonSerializer.Deserialize<StartOrchestration>(json, MessagingJson.Options)!;

        Assert.Null(start.Workflow.CacheRefs![0].Version);
        Assert.Equal(id, start.Workflow.CacheRefs[0].CacheId);
    }

    [Fact]
    public void AVersionRoundTrips()
    {
        var id = Guid.NewGuid();
        var json = JsonSerializer.Serialize(new CacheRefL1(id, "r", 42u), MessagingJson.Options);

        var back = JsonSerializer.Deserialize<CacheRefL1>(json, MessagingJson.Options)!;

        Assert.Equal(42u, back.Version);
    }
}
