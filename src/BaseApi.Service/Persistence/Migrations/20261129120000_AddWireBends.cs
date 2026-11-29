using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace BaseApi.Service.Persistence.Migrations
{
    /// <summary>
    /// Optional wire bends (Acto): how far a wire's middle is pulled from its natural curve. Two nullable
    /// double columns on the step link; null means straight, so every existing wire stays as it is.
    /// </summary>
    public partial class AddWireBends : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<double>(
                name: "bend_x",
                table: "step_next_steps",
                type: "double precision",
                nullable: true);

            migrationBuilder.AddColumn<double>(
                name: "bend_y",
                table: "step_next_steps",
                type: "double precision",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "bend_x",
                table: "step_next_steps");

            migrationBuilder.DropColumn(
                name: "bend_y",
                table: "step_next_steps");
        }
    }
}
