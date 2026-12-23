using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace BaseApi.Service.Persistence.Migrations
{
    /// <summary>
    /// Optional entry-arrow bends (Acto): how far a workflow's arrow from its triangle to an entry step is pulled from
    /// its natural curve. Two nullable double columns on the workflow-entry-step link; null means straight, so every
    /// arrow stays as it is.
    /// </summary>
    public partial class AddEntryBends : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<double>(
                name: "bend_x",
                table: "workflow_entry_steps",
                type: "double precision",
                nullable: true);

            migrationBuilder.AddColumn<double>(
                name: "bend_y",
                table: "workflow_entry_steps",
                type: "double precision",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "bend_x",
                table: "workflow_entry_steps");

            migrationBuilder.DropColumn(
                name: "bend_y",
                table: "workflow_entry_steps");
        }
    }
}
