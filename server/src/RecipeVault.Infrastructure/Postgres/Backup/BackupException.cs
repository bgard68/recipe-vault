namespace RecipeVault.Infrastructure.Postgres.Backup;

/// <summary>What is wrong with a backup or a restore. The name is logged, so it says enough by itself.</summary>
internal enum BackupProblem
{
    /// <summary>A setting cannot be used.</summary>
    Settings,

    /// <summary>The file is not a backup, was cut off, or is not as it was written.</summary>
    Damaged,

    /// <summary>The file was made for another key pair.</summary>
    WrongKey,

    /// <summary>The backup would take more room than all of them together may.</summary>
    TooLarge,

    /// <summary>The database to restore into holds documents.</summary>
    NotEmpty,

    /// <summary>What is in the database after a restore is not what is in the backup.</summary>
    Different,

    /// <summary>The connection was lost during the commit of a restore: it is done, or it is not.</summary>
    MayBeDone,
}

/// <summary>A backup or a restore cannot go on. The message is a fixed text: no path, key or stored text is ever in it.</summary>
internal sealed class BackupException(BackupProblem problem, string message, Exception? inner = null) : Exception(message, inner)
{
    public BackupProblem Problem { get; } = problem;

    public static BackupException Damaged(string message, Exception? inner = null) => new(BackupProblem.Damaged, message, inner);
}
