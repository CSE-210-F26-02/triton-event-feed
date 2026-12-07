# Campus building lists

One CSV file per campus. The backend loads every list in this folder into the
database at startup (`places/campus_building_lists.py`). After that, the compose form's
"Location name" box understands classrooms written as a building code and a
room: typing `WLH 2005` suggests "Warren Lecture Hall 2005" at that
building's map position.

The folder comes from the `CAMPUS_BUILDINGS_DIR` setting
(`backend/.env.example`). It defaults to this folder.

## Adding a campus

1. Add a file named after the campus: lower-case letters, digits, `-` or
   `_`, ending in `.csv`. For example, `uci.csv` holds campus `uci`.
2. Give it this header, then one building per row:

   ```csv
   code,name,lat,lng
   WLH,Warren Lecture Hall,32.880526,-117.234390
   ```

   - `code`: the building code as written before a room number, in capital
     letters and digits. Each code may appear only once per campus, but two
     campuses may share a code.
   - `name`: the building's full name, as suggested to hosts.
   - `lat`, `lng`: the building's position in degrees.

3. Restart the backend. A deployment only suggests buildings inside its
   `PLACE_SEARCH_BOUNDS`, so each site offers only its own campus.

If a list can't be used (wrong header, invalid row, or a repeated code), the
backend leaves it out and logs which file and line is wrong. The other lists
still load.

## Sources of `ucsd.csv`

- **Codes and names:** UC San Diego Facilities' list of buildings with
  general-assignment classrooms (<https://facilities.ucsd.edu/Classrooms/>).
- **Positions:** the buildings as mapped in OpenStreetMap (© OpenStreetMap
  contributors, ODbL).
- **Not included yet:** the Social Sciences Building (`SSB`). OpenStreetMap
  doesn't have it under that name, so add its row once its position is
  confirmed.
