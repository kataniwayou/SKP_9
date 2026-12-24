using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace BaseApi.Service.Persistence.Migrations
{
    /// <summary>
    /// Optional connection points (Acto): which side of a card (0-3) or point of a workflow's circle (0-11) a wire, entry
    /// arrow or cache line leaves from and enters by. Two nullable smallint columns on each of the step link, the
    /// workflow-entry-step link and the workflow-cache link; null lets the board pick, so every line stays as it is.
    /// </summary>
    public partial class AddLinePoints : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<short>(
                name: "from_point",
                table: "step_next_steps",
                type: "smallint",
                nullable: true);

            migrationBuilder.AddColumn<short>(
                name: "to_point",
                table: "step_next_steps",
                type: "smallint",
                nullable: true);

            migrationBuilder.AddColumn<short>(
                name: "from_point",
                table: "workflow_entry_steps",
                type: "smallint",
                nullable: true);

            migrationBuilder.AddColumn<short>(
                name: "to_point",
                table: "workflow_entry_steps",
                type: "smallint",
                nullable: true);

            migrationBuilder.AddColumn<short>(
                name: "from_point",
                table: "workflow_caches",
                type: "smallint",
                nullable: true);

            migrationBuilder.AddColumn<short>(
                name: "to_point",
                table: "workflow_caches",
                type: "smallint",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "from_point",
                table: "step_next_steps");

            migrationBuilder.DropColumn(
                name: "to_point",
                table: "step_next_steps");

            migrationBuilder.DropColumn(
                name: "from_point",
                table: "workflow_entry_steps");

            migrationBuilder.DropColumn(
                name: "to_point",
                table: "workflow_entry_steps");

            migrationBuilder.DropColumn(
                name: "from_point",
                table: "workflow_caches");

            migrationBuilder.DropColumn(
                name: "to_point",
                table: "workflow_caches");
        }
    }
}
