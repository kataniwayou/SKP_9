using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace BaseApi.Service.Persistence.Migrations
{
    /// <summary>
    /// Acto drops card rotation for connection points. Before the column goes, any turn is kept as points: a turned
    /// step's wires out, wires in and entry arrows in, a turned cache's lines in, a turned workflow's entry arrows and
    /// cache lines out of its circle. Only where the point is still null, so a point set by hand wins. Down puts the
    /// empty columns back; it does not turn the points back into rotations.
    /// </summary>
    public partial class DropRotation : Migration
    {
        private static readonly string[] Tables = ["steps", "workflows", "caches"];

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // turned steps: their wires out, wires in, entry arrows in
            migrationBuilder.Sql("UPDATE step_next_steps j SET from_point = (0 + s.rotation/90) % 4 FROM steps s WHERE j.step_id = s.id AND s.rotation IN (90,180,270) AND j.from_point IS NULL;");
            migrationBuilder.Sql("UPDATE step_next_steps j SET to_point = (2 + s.rotation/90) % 4 FROM steps s WHERE j.next_step_id = s.id AND s.rotation IN (90,180,270) AND j.to_point IS NULL;");
            migrationBuilder.Sql("UPDATE workflow_entry_steps j SET to_point = (2 + s.rotation/90) % 4 FROM steps s WHERE j.step_id = s.id AND s.rotation IN (90,180,270) AND j.to_point IS NULL;");
            // turned caches: their cache lines in
            migrationBuilder.Sql("UPDATE workflow_caches j SET to_point = (3 + c.rotation/90) % 4 FROM caches c WHERE j.cache_id = c.id AND c.rotation IN (90,180,270) AND j.to_point IS NULL;");
            // turned workflows: entry arrows and cache lines out of the circle
            migrationBuilder.Sql("UPDATE workflow_entry_steps j SET from_point = (0 + 3*w.rotation/90) % 12 FROM workflows w WHERE j.workflow_id = w.id AND w.rotation IN (90,180,270) AND j.from_point IS NULL;");
            migrationBuilder.Sql("UPDATE workflow_caches j SET from_point = (6 + 3*w.rotation/90) % 12 FROM workflows w WHERE j.workflow_id = w.id AND w.rotation IN (90,180,270) AND j.from_point IS NULL;");

            foreach (var table in Tables)
            {
                migrationBuilder.DropColumn(name: "rotation", table: table);
            }
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            foreach (var table in Tables)
            {
                migrationBuilder.AddColumn<int>(
                    name: "rotation",
                    table: table,
                    type: "integer",
                    nullable: true);
            }
        }
    }
}
