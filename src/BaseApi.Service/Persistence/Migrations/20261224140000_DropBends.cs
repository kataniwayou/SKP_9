using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace BaseApi.Service.Persistence.Migrations
{
    /// <summary>
    /// Acto no longer lets the user bend lines [user, 2026-12-24]: wires, cache lines and entry arrows curve
    /// automatically, so the bend columns on their link rows go. Down puts the empty columns back; the bends
    /// dropped by Up are not restored.
    /// </summary>
    public partial class DropBends : Migration
    {
        private static readonly string[] Tables = ["step_next_steps", "workflow_entry_steps", "workflow_caches"];
        private static readonly string[] Columns = ["bend_x", "bend_y"];

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            foreach (var table in Tables)
            {
                foreach (var column in Columns)
                {
                    migrationBuilder.DropColumn(name: column, table: table);
                }
            }
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            foreach (var table in Tables)
            {
                foreach (var column in Columns)
                {
                    migrationBuilder.AddColumn<double>(
                        name: column,
                        table: table,
                        type: "double precision",
                        nullable: true);
                }
            }
        }
    }
}
