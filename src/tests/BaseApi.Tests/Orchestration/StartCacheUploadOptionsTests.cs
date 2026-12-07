using BaseApi.Service.Features.Orchestration.Projection;
using BaseApi.Service.Features.Workflow.Delete;
using Xunit;

namespace BaseApi.Tests.Orchestration;

/// <summary>
/// The start's upload ceiling (2026-12-07): one total, sized by the pages the runs will read, capped under the
/// starting marker's TTL. Pages count by the larger of the row and the character bound.
/// </summary>
public sealed class StartCacheUploadOptionsTests
{
    private static readonly StartCacheUploadOptions D = StartCacheUploadOptions.Default;

    [Fact]
    public void TheDefaultsAreTenSecondsPlusAQuarterSecondPerPage()
    {
        Assert.Equal(TimeSpan.FromSeconds(10), D.Base);
        Assert.Equal(TimeSpan.FromMilliseconds(250), D.PerPage);
        Assert.Equal(5_000, D.BatchRows);
        Assert.Equal(8_000_000, D.PageChars);
    }

    [Fact]
    public void TheCapStaysAMinuteUnderTheStartingMarkerTtl()
    {
        Assert.Equal(RedisWorkflowRunGuard.StartingTtl - TimeSpan.FromMinutes(1), D.Cap);
        Assert.True(D.Cap < RedisWorkflowRunGuard.StartingTtl);
    }

    [Theory]
    [InlineData(0, 0, 0)]                     // an empty cache reads no page
    [InlineData(1, 10, 1)]
    [InlineData(5_000, 70_000, 1)]
    [InlineData(5_001, 70_000, 2)]
    [InlineData(1_050_000, 28_288_890, 210)]  // chain-big-1m: rows decide
    [InlineData(10_000, 20_000_000, 3)]       // 2,000-char values: characters decide (8M per page)
    public void PagesAreTheLargerOfTheRowAndCharacterBounds(long rows, long chars, long pages)
        => Assert.Equal(pages, D.PagesFor(rows, chars));

    [Theory]
    [InlineData(0, 10_000)]
    [InlineData(1, 10_250)]
    [InlineData(210, 62_500)]                 // the 1.05M-row start (11 s measured)
    [InlineData(920, 240_000)]                // exactly the cap
    [InlineData(1_000_000, 240_000)]          // never above it
    public void TheCeilingIsBasePlusPagesTimesPerPageUpToTheCap(long pages, int ms)
        => Assert.Equal(TimeSpan.FromMilliseconds(ms), D.CeilingFor(pages));

    [Fact]
    public void AFixedCeilingIgnoresThePages()
    {
        var f = StartCacheUploadOptions.Fixed(TimeSpan.FromMilliseconds(200), batchRows: 1);
        Assert.Equal(TimeSpan.FromMilliseconds(200), f.CeilingFor(0));
        Assert.Equal(TimeSpan.FromMilliseconds(200), f.CeilingFor(1_000));
        Assert.Equal(1, f.BatchRows);
    }
}
