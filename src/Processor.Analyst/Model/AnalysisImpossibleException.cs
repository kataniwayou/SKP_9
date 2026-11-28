namespace Processor.Analyst.Model;

/// <summary>
/// The model backend could not be used: unreachable, timed out, or a reply that is not a valid
/// result. Not a verdict about the system. <c>AgentLoop</c> turns it into a <c>FailedException</c>
/// ("the model could not be reached"), the one facility failure besides every evidence source being
/// down and a missing payload that fails the step.
/// </summary>
internal sealed class AnalysisImpossibleException(string why, Exception? innerException = null)
    : Exception(why, innerException);
