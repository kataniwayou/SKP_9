using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace BaseApi.Service.Persistence.Migrations
{
    /// <summary>
    /// Optional cache-line bends (Acto): how far a workflow's dashed line to a cache is pulled from its natural
    /// curve. Two nullable double columns on the workflow-cache link; null means straight, so every line stays as it is.
    /// </summary>
    public partial class AddCacheBends : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<double>(
                name: "bend_x",
                table: "workflow_caches",
                type: "double precision",
                nullable: true);

            migrationBuilder.AddColumn<double>(
                name: "bend_y",
                table: "workflow_caches",
                type: "double precision",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "bend_x",
                table: "workflow_caches");

            migrationBuilder.DropColumn(
                name: "bend_y",
                table: "workflow_caches");
        }
    }
}
